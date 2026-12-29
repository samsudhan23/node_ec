const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Users = require('../model/User');
const Products = require('../model/ProductModel');
const membershipService = require('../services/membershipService');

const router = express.Router();
const {
    Membership,
    MembershipPlan,
    MembershipPayment
} = membershipService;

function sendError(res, error) {
    const status = error.status || 500;
    return res.status(status).json({
        success: false,
        code: status,
        message: status === 500 ? 'Server Error' : error.message
    });
}

async function loadUser(req) {
    const userId = req.headers['x-user-id'] || req.body?.userId || req.query?.userId;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
        return null;
    }
    const user = await Users.findById(userId).select('name email role isBlocked');
    if (!user || user.isBlocked) return null;
    return user;
}

async function requireUser(req, res, next) {
    try {
        const user = await loadUser(req);
        if (!user) {
            return res.status(401).json({ success: false, code: 401, message: 'Authentication required' });
        }
        req.user = user;
        return next();
    } catch (error) {
        return sendError(res, error);
    }
}

async function requireAdmin(req, res, next) {
    try {
        const user = await loadUser(req);
        if (!user || user.role !== 'admin') {
            return res.status(403).json({ success: false, code: 403, message: 'Admin access only' });
        }
        req.user = user;
        return next();
    } catch (error) {
        return sendError(res, error);
    }
}

function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

router.get('/membership/plans', async (req, res) => {
    try {
        await membershipService.seedDefaultPlans();
        const plans = await MembershipPlan.find({ isActive: true }).sort({ price: 1 });
        return res.status(200).json({ success: true, code: 200, result: plans });
    } catch (error) {
        return sendError(res, error);
    }
});

router.get('/membership/me', requireUser, async (req, res) => {
    try {
        if (req.user.role !== 'user') {
            return res.status(400).json({ success: false, code: 400, message: 'Membership is available for customer accounts' });
        }
        const membership = await membershipService.ensureMembershipForUser(req.user._id);
        const result = await membershipService.serializeMembership(membership);
        return res.status(200).json({ success: true, code: 200, result });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/membership/quote', requireUser, async (req, res) => {
    try {
        const result = await membershipService.quoteCart(req.user._id, req.body?.items || []);
        return res.status(200).json({ success: true, code: 200, result });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/membership/price-preview', async (req, res) => {
    try {
        const user = await loadUser(req);
        const membership = user?.role === 'user'
            ? await membershipService.serializeMembership(await membershipService.ensureMembershipForUser(user._id))
            : null;
        const ids = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
        const products = ids.length
            ? await Products.find({ _id: { $in: ids } })
            : [];
        const result = products.map((product) => ({
            productId: product._id,
            ...membershipService.priceForProduct(product, membership)
        }));
        return res.status(200).json({ success: true, code: 200, result, membership });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/membership/payments/create', requireUser, async (req, res) => {
    try {
        if (req.user.role !== 'user') {
            return res.status(400).json({ success: false, code: 400, message: 'Only customers can purchase membership' });
        }
        const appSettings = await require('../services/appSettingsService').getSettings();
        if (appSettings.enableOnline === false) {
            return res.status(400).json({ success: false, code: 400, message: 'Online payments are currently disabled' });
        }
        const plan = await MembershipPlan.findById(req.body?.planId);
        if (!plan || !plan.isActive) {
            return res.status(400).json({ success: false, code: 400, message: 'Selected membership plan is not available' });
        }

        const membership = await membershipService.ensureMembershipForUser(req.user._id);
        await MembershipPayment.updateMany(
            { userId: req.user._id, status: 'pending' },
            { $set: { status: 'cancelled', failureReason: 'Replaced by a new payment request' } }
        );
        membership.status = 'pending_payment';
        membership.history.push({
            action: 'payment_started',
            status: 'pending_payment',
            planId: plan._id,
            planName: plan.name,
            amount: plan.price,
            createdAt: new Date()
        });
        await membership.save();

        const payment = await MembershipPayment.create({
            userId: req.user._id,
            membershipId: membership._id,
            planId: plan._id,
            amount: plan.price,
            currency: appSettings.currencyCode || 'INR',
            status: 'pending',
            gateway: membershipService.razorpayConfigured() ? 'razorpay' : 'server'
        });

        if (membershipService.razorpayConfigured()) {
            try {
                const order = await membershipService.createRazorpayOrder(plan.price, String(payment._id));
                payment.razorpayOrderId = order.id;
                await payment.save();
                return res.status(200).json({
                    success: true,
                    code: 200,
                    result: {
                        paymentId: payment._id,
                        amount: plan.price,
                        gateway: 'razorpay',
                        razorpayOrderId: order.id,
                        razorpayKeyId: process.env.RAZORPAY_KEY_ID
                    }
                });
            } catch (gatewayError) {
                payment.status = 'failed';
                payment.failureReason = gatewayError.message;
                await payment.save();
                await membershipService.refreshMembership(membership);
                gatewayError.status = 502;
                throw gatewayError;
            }
        }

        const verifyToken = crypto.randomBytes(24).toString('hex');
        payment.verifyTokenHash = hashToken(verifyToken);
        await payment.save();
        return res.status(200).json({
            success: true,
            code: 200,
            result: {
                paymentId: payment._id,
                amount: plan.price,
                gateway: 'server',
                verifyToken
            }
        });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/membership/payments/verify', requireUser, async (req, res) => {
    try {
        const payment = await MembershipPayment.findById(req.body?.paymentId);
        if (!payment || String(payment.userId) !== String(req.user._id)) {
            return res.status(404).json({ success: false, code: 404, message: 'Payment not found' });
        }
        if (payment.status === 'paid') {
            const membership = await membershipService.serializeMembership(await Membership.findById(payment.membershipId));
            return res.status(200).json({ success: true, code: 200, message: 'Membership already activated', result: membership });
        }
        if (payment.status !== 'pending') {
            return res.status(400).json({ success: false, code: 400, message: 'Payment is not pending' });
        }

        const plan = await MembershipPlan.findById(payment.planId);
        if (!plan) {
            return res.status(400).json({ success: false, code: 400, message: 'Plan is no longer available' });
        }
        if (Number(payment.amount) !== Number(plan.price)) {
            return res.status(400).json({ success: false, code: 400, message: 'Payment amount does not match the plan price' });
        }

        if (payment.gateway === 'razorpay') {
            const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
            if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
                return res.status(400).json({ success: false, code: 400, message: 'Payment verification details are required' });
            }
            if (razorpay_order_id !== payment.razorpayOrderId) {
                return res.status(400).json({ success: false, code: 400, message: 'Payment order mismatch' });
            }
            if (!membershipService.verifyRazorpaySignature(razorpay_order_id, razorpay_payment_id, razorpay_signature)) {
                payment.status = 'failed';
                payment.failureReason = 'Invalid payment signature';
                await payment.save();
                const membership = await Membership.findById(payment.membershipId);
                await membershipService.refreshMembership(membership);
                if (membership.status === 'pending_payment') {
                    membership.status = membership.paidExpiryDate && new Date(membership.paidExpiryDate) > new Date()
                        ? 'active'
                        : (membership.trialExpiryDate && new Date(membership.trialExpiryDate) > new Date() ? 'trial' : 'expired');
                    await membership.save();
                }
                return res.status(400).json({ success: false, code: 400, message: 'Payment verification failed' });
            }
            const duplicate = await MembershipPayment.findOne({ razorpayPaymentId: razorpay_payment_id, _id: { $ne: payment._id } });
            if (duplicate) {
                return res.status(409).json({ success: false, code: 409, message: 'Payment already processed' });
            }
            payment.razorpayPaymentId = razorpay_payment_id;
            payment.razorpaySignature = razorpay_signature;
        } else {
            const token = req.body?.verifyToken;
            if (!token || hashToken(token) !== payment.verifyTokenHash) {
                return res.status(400).json({ success: false, code: 400, message: 'Payment verification failed' });
            }
        }

        const paidPayment = await MembershipPayment.findOneAndUpdate(
            { _id: payment._id, status: 'pending' },
            {
                $set: {
                    status: 'paid',
                    paidAt: new Date(),
                    razorpayPaymentId: payment.razorpayPaymentId,
                    razorpaySignature: payment.razorpaySignature
                }
            },
            { new: true }
        );
        if (!paidPayment) {
            const current = await MembershipPayment.findById(payment._id);
            if (current?.status === 'paid') {
                const membership = await membershipService.serializeMembership(await Membership.findById(payment.membershipId));
                return res.status(200).json({ success: true, code: 200, message: 'Membership already activated', result: membership });
            }
            return res.status(400).json({ success: false, code: 400, message: 'Payment is not pending' });
        }

        const membership = await Membership.findById(paidPayment.membershipId);
        await membershipService.activatePaidMembership(membership, plan, paidPayment);
        const result = await membershipService.serializeMembership(membership);
        return res.status(200).json({ success: true, code: 200, message: 'Membership activated', result });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/membership/payments/cancel', requireUser, async (req, res) => {
    try {
        const payment = await MembershipPayment.findById(req.body?.paymentId);
        if (!payment || String(payment.userId) !== String(req.user._id)) {
            return res.status(404).json({ success: false, code: 404, message: 'Payment not found' });
        }
        if (payment.status === 'pending') {
            payment.status = req.body?.failed ? 'failed' : 'cancelled';
            payment.failureReason = req.body?.reason || (req.body?.failed ? 'Payment failed' : 'Payment cancelled');
            await payment.save();
        }
        const membership = await Membership.findById(payment.membershipId);
        await membershipService.refreshMembership(membership);
        if (membership.status === 'pending_payment') {
            membership.status = membership.paidExpiryDate && new Date(membership.paidExpiryDate) > new Date()
                ? 'active'
                : (membership.trialExpiryDate && new Date(membership.trialExpiryDate) > new Date() ? 'trial' : 'expired');
            await membership.save();
        }
        const result = await membershipService.serializeMembership(membership);
        return res.status(200).json({ success: true, code: 200, result });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/membership/cancel', requireUser, async (req, res) => {
    try {
        const membership = await membershipService.ensureMembershipForUser(req.user._id);
        if (membership.status === 'cancelled') {
            return res.status(200).json({ success: true, code: 200, result: await membershipService.serializeMembership(membership) });
        }
        membership.status = 'cancelled';
        membership.cancelledAt = new Date();
        membership.history.push({ action: 'cancelled', status: 'cancelled', note: 'Cancelled by customer' });
        await membership.save();
        return res.status(200).json({ success: true, code: 200, result: await membershipService.serializeMembership(membership) });
    } catch (error) {
        return sendError(res, error);
    }
});

router.get('/admin/membership/stats', requireAdmin, async (req, res) => {
    try {
        await membershipService.expireDueMemberships();
        const users = await Users.find({ role: 'user' }).select('_id');
        for (const user of users) {
            await membershipService.ensureMembershipForUser(user._id);
        }
        const [trial, active, expired, cancelled, pending, revenue] = await Promise.all([
            Membership.countDocuments({ status: 'trial' }),
            Membership.countDocuments({ status: 'active' }),
            Membership.countDocuments({ status: 'expired' }),
            Membership.countDocuments({ status: 'cancelled' }),
            Membership.countDocuments({ status: 'pending_payment' }),
            MembershipPayment.aggregate([
                { $match: { status: 'paid' } },
                { $group: { _id: null, total: { $sum: '$amount' } } }
            ])
        ]);
        return res.status(200).json({
            success: true,
            code: 200,
            result: {
                trial,
                active,
                expired,
                cancelled,
                pending,
                revenue: revenue[0]?.total || 0
            }
        });
    } catch (error) {
        return sendError(res, error);
    }
});

router.get('/admin/membership/settings', requireAdmin, async (req, res) => {
    try {
        const settings = await membershipService.getSettings();
        return res.status(200).json({ success: true, code: 200, result: settings });
    } catch (error) {
        return sendError(res, error);
    }
});

router.put('/admin/membership/settings', requireAdmin, async (req, res) => {
    try {
        const settings = await membershipService.getSettings();
        const value = Number(req.body?.trialDurationValue);
        const unit = req.body?.trialDurationUnit === 'months' ? 'months' : 'days';
        const warningDays = Number(req.body?.expiryWarningDays);
        const timeoutMinutes = Number(req.body?.pendingPaymentTimeoutMinutes);
        if (!value || value < 1) {
            return res.status(400).json({ success: false, code: 400, message: 'Trial duration must be at least 1' });
        }
        if (!warningDays || warningDays < 1) {
            return res.status(400).json({ success: false, code: 400, message: 'Expiry warning days must be at least 1' });
        }
        if (!timeoutMinutes || timeoutMinutes < 1) {
            return res.status(400).json({ success: false, code: 400, message: 'Payment timeout must be at least 1 minute' });
        }
        settings.trialDurationValue = value;
        settings.trialDurationUnit = unit;
        settings.expiryWarningDays = warningDays;
        settings.pendingPaymentTimeoutMinutes = timeoutMinutes;
        if (req.body?.defaultBenefits) {
            const discount = Number(req.body.defaultBenefits.discountPercentage);
            const rewardPoints = Number(req.body.defaultBenefits.rewardPoints);
            if (Number.isNaN(discount) || discount < 0 || discount > 90) {
                return res.status(400).json({ success: false, code: 400, message: 'Trial discount must be between 0 and 90' });
            }
            if (Number.isNaN(rewardPoints) || rewardPoints < 0) {
                return res.status(400).json({ success: false, code: 400, message: 'Reward points cannot be negative' });
            }
            settings.defaultBenefits = {
                discountPercentage: discount,
                freeShipping: Boolean(req.body.defaultBenefits.freeShipping),
                memberOnlyAccess: req.body.defaultBenefits.memberOnlyAccess !== false,
                exclusiveOffers: String(req.body.defaultBenefits.exclusiveOffers || ''),
                rewardPoints
            };
        }
        await settings.save();
        return res.status(200).json({ success: true, code: 200, result: settings });
    } catch (error) {
        return sendError(res, error);
    }
});

router.get('/admin/membership/plans', requireAdmin, async (req, res) => {
    try {
        await membershipService.seedDefaultPlans();
        const plans = await MembershipPlan.find().sort({ createdAt: -1 });
        return res.status(200).json({ success: true, code: 200, result: plans });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/admin/membership/plans', requireAdmin, async (req, res) => {
    try {
        const plan = await MembershipPlan.create(sanitizePlan(req.body));
        return res.status(200).json({ success: true, code: 200, result: plan });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({ success: false, code: 400, message: 'A plan with this name already exists' });
        }
        return sendError(res, error);
    }
});

router.put('/admin/membership/plans/:id', requireAdmin, async (req, res) => {
    try {
        const plan = await MembershipPlan.findByIdAndUpdate(req.params.id, sanitizePlan(req.body), { new: true, runValidators: true });
        if (!plan) {
            return res.status(404).json({ success: false, code: 404, message: 'Plan not found' });
        }
        return res.status(200).json({ success: true, code: 200, result: plan });
    } catch (error) {
        return sendError(res, error);
    }
});

router.delete('/admin/membership/plans/:id', requireAdmin, async (req, res) => {
    try {
        const inUse = await Membership.exists({ planId: req.params.id, status: { $in: ['active', 'pending_payment'] } });
        if (inUse) {
            const plan = await MembershipPlan.findByIdAndUpdate(req.params.id, { isActive: false }, { new: true });
            return res.status(200).json({ success: true, code: 200, message: 'Plan is in use and was deactivated', result: plan });
        }
        await MembershipPlan.findByIdAndDelete(req.params.id);
        return res.status(200).json({ success: true, code: 200, message: 'Plan deleted' });
    } catch (error) {
        return sendError(res, error);
    }
});

router.get('/admin/membership/members', requireAdmin, async (req, res) => {
    try {
        await membershipService.expireDueMemberships();
        const users = await Users.find({ role: 'user' }).select('name email phoneNumber createdAt');
        for (const user of users) {
            await membershipService.ensureMembershipForUser(user._id);
        }
        const search = String(req.query.search || '').trim().toLowerCase();
        const status = String(req.query.status || '').trim();
        const memberships = await Membership.find()
            .populate('userId', 'name email phoneNumber')
            .populate('planId')
            .sort({ updatedAt: -1 });
        const result = [];
        for (const membership of memberships) {
            await membershipService.refreshMembership(membership);
            const row = await membershipService.serializeMembership(membership);
            if (status && row.status !== status) continue;
            if (search) {
                const hay = `${row.user?.name || ''} ${row.user?.email || ''} ${row.membershipId || ''}`.toLowerCase();
                if (!hay.includes(search)) continue;
            }
            result.push(row);
        }
        return res.status(200).json({ success: true, code: 200, result });
    } catch (error) {
        return sendError(res, error);
    }
});

router.post('/admin/membership/members/:id/activate', requireAdmin, async (req, res) => {
    try {
        const membership = await Membership.findById(req.params.id);
        if (!membership) {
            return res.status(404).json({ success: false, code: 404, message: 'Membership not found' });
        }
        const plan = req.body?.planId ? await MembershipPlan.findById(req.body.planId) : null;
        const days = Number(req.body?.extendDays) || 0;
        const now = new Date();
        if (plan) {
            membership.planId = plan._id;
            membership.membershipType = 'paid';
            membership.status = 'active';
            membership.paidStartDate = now;
            membership.paidExpiryDate = membershipService.addDuration(now, plan.durationValue, plan.durationUnit);
            membership.history.push({
                action: 'admin_activated',
                status: 'active',
                planId: plan._id,
                planName: plan.name,
                startDate: membership.paidStartDate,
                expiryDate: membership.paidExpiryDate,
                note: 'Activated by admin'
            });
        } else if (days > 0) {
            const current = membership.status === 'active' && membership.paidExpiryDate && new Date(membership.paidExpiryDate) > now
                ? new Date(membership.paidExpiryDate)
                : now;
            membership.status = membership.membershipType === 'paid' ? 'active' : membership.status === 'trial' ? 'trial' : 'active';
            if (membership.status === 'trial') {
                membership.trialExpiryDate = membershipService.addDuration(current, days, 'days');
            } else {
                membership.membershipType = 'paid';
                membership.status = 'active';
                membership.paidStartDate = membership.paidStartDate || now;
                membership.paidExpiryDate = membershipService.addDuration(current, days, 'days');
            }
            membership.history.push({
                action: 'admin_extended',
                status: membership.status,
                expiryDate: membership.paidExpiryDate || membership.trialExpiryDate,
                note: `Extended by ${days} day(s)`
            });
        } else {
            return res.status(400).json({ success: false, code: 400, message: 'Select a plan or extension days' });
        }
        membership.cancelledAt = undefined;
        await membership.save();
        return res.status(200).json({ success: true, code: 200, result: await membershipService.serializeMembership(membership) });
    } catch (error) {
        return sendError(res, error);
    }
});

function sanitizePlan(body = {}) {
    return {
        name: String(body.name || '').trim(),
        price: Number(body.price),
        durationValue: Number(body.durationValue),
        durationUnit: body.durationUnit === 'days' ? 'days' : 'months',
        discountPercentage: Number(body.discountPercentage) || 0,
        freeShipping: Boolean(body.freeShipping),
        exclusiveOffers: String(body.exclusiveOffers || ''),
        memberOnlyAccess: body.memberOnlyAccess !== false,
        rewardPoints: Number(body.rewardPoints) || 0,
        description: String(body.description || ''),
        isActive: body.isActive !== false
    };
}

module.exports = router;
