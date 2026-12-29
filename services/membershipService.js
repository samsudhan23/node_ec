const crypto = require('crypto');
const axios = require('axios');
const mongoose = require('mongoose');
const Users = require('../model/User');
const Products = require('../model/ProductModel');
const Membership = require('../model/Membership');
const MembershipPlan = require('../model/MembershipPlan');
const MembershipPayment = require('../model/MembershipPayment');
const MembershipSettings = require('../model/MembershipSettings');
const appSettingsService = require('./appSettingsService');

const DAY_MS = 24 * 60 * 60 * 1000;

function addDuration(start, value, unit) {
    const date = new Date(start);
    const amount = Math.max(1, Number(value) || 1);
    if (unit === 'months') {
        date.setMonth(date.getMonth() + amount);
    } else {
        date.setDate(date.getDate() + amount);
    }
    return date;
}

function remainingDays(expiry) {
    if (!expiry) return 0;
    return Math.max(0, Math.ceil((new Date(expiry).getTime() - Date.now()) / DAY_MS));
}

function currentExpiry(membership) {
    if (!membership) return null;
    if (membership.status === 'trial') return membership.trialExpiryDate;
    if (membership.status === 'active' || membership.status === 'pending_payment') {
        return membership.paidExpiryDate || membership.trialExpiryDate;
    }
    return membership.paidExpiryDate || membership.trialExpiryDate;
}

function isEligible(membership) {
    if (!membership) return false;
    if (!['trial', 'active', 'pending_payment'].includes(membership.status)) return false;
    const expiry = currentExpiry(membership);
    return Boolean(expiry && new Date(expiry).getTime() > Date.now());
}

function sellingPrice(product) {
    const discount = product?.discountPrice;
    if (discount !== null && discount !== undefined && discount !== '') {
        return Number(discount) || 0;
    }
    return Number(product?.price) || 0;
}

function roundMoney(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
}

async function getSettings() {
    let settings = await MembershipSettings.findOne({ key: 'default' });
    if (!settings) {
        settings = await MembershipSettings.create({ key: 'default' });
    }
    let changed = false;
    if (!settings.pendingPaymentTimeoutMinutes) {
        settings.pendingPaymentTimeoutMinutes = 30;
        changed = true;
    }
    if (settings.defaultBenefits?.memberOnlyAccess === undefined || settings.defaultBenefits?.memberOnlyAccess === null) {
        settings.defaultBenefits.memberOnlyAccess = true;
        changed = true;
    }
    if (changed) {
        await settings.save();
    }
    return settings;
}

async function seedDefaultPlans() {
    const count = await MembershipPlan.countDocuments();
    if (count > 0) return;
    await MembershipPlan.insertMany([
        {
            name: 'Monthly Membership',
            price: 199,
            durationValue: 1,
            durationUnit: 'months',
            discountPercentage: 10,
            freeShipping: true,
            exclusiveOffers: 'Member pricing and free shipping on every order.',
            memberOnlyAccess: true,
            rewardPoints: 50,
            description: 'Flexible monthly access to GC Cloths member benefits.',
            isActive: true
        },
        {
            name: 'Quarterly Membership',
            price: 499,
            durationValue: 3,
            durationUnit: 'months',
            discountPercentage: 12,
            freeShipping: true,
            exclusiveOffers: 'Higher member discount plus quarterly reward points.',
            memberOnlyAccess: true,
            rewardPoints: 150,
            description: 'Best value for regular shoppers across a season.',
            isActive: true
        },
        {
            name: 'Yearly Membership',
            price: 1499,
            durationValue: 12,
            durationUnit: 'months',
            discountPercentage: 15,
            freeShipping: true,
            exclusiveOffers: 'Maximum member savings, free shipping, and yearly rewards.',
            memberOnlyAccess: true,
            rewardPoints: 600,
            description: 'Full-year membership with the highest member discount.',
            isActive: true
        }
    ]);
}

function membershipCode() {
    return `MEM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function pushHistory(membership, entry) {
    membership.history = membership.history || [];
    membership.history.push({ ...entry, createdAt: new Date() });
}

async function refreshMembership(membership) {
    if (!membership) return null;
    const now = Date.now();
    let changed = false;

    if (membership.status === 'pending_payment') {
        const pending = await MembershipPayment.findOne({
            membershipId: membership._id,
            status: 'pending'
        }).sort({ createdAt: -1 });
        const settings = await getSettings();
        const timeoutMs = Math.max(1, Number(settings.pendingPaymentTimeoutMinutes) || 30) * 60 * 1000;
        const stale = !pending || (now - new Date(pending.createdAt).getTime() > timeoutMs);
        if (stale) {
            if (pending) {
                pending.status = 'cancelled';
                pending.failureReason = 'Payment window expired';
                await pending.save();
            }
            if (membership.paidExpiryDate && new Date(membership.paidExpiryDate).getTime() > now) {
                membership.status = 'active';
            } else if (membership.trialExpiryDate && new Date(membership.trialExpiryDate).getTime() > now && membership.membershipType === 'trial') {
                membership.status = 'trial';
            } else {
                membership.status = 'expired';
            }
            changed = true;
        }
    }

    if (membership.status === 'trial' && membership.trialExpiryDate && new Date(membership.trialExpiryDate).getTime() <= now) {
        membership.status = 'expired';
        pushHistory(membership, { action: 'trial_expired', status: 'expired', expiryDate: membership.trialExpiryDate });
        changed = true;
    }

    if (membership.status === 'active' && membership.paidExpiryDate && new Date(membership.paidExpiryDate).getTime() <= now) {
        membership.status = 'expired';
        pushHistory(membership, { action: 'paid_expired', status: 'expired', expiryDate: membership.paidExpiryDate });
        changed = true;
    }

    if (changed) {
        await membership.save();
    }
    return membership;
}

async function expireDueMemberships() {
    const now = new Date();
    const due = await Membership.find({
        $or: [
            { status: 'trial', trialExpiryDate: { $lte: now } },
            { status: 'active', paidExpiryDate: { $lte: now } },
            { status: 'pending_payment' }
        ]
    });
    for (const membership of due) {
        await refreshMembership(membership);
    }
    return due.length;
}

async function startTrialForUser(userId) {
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
        const error = new Error('Valid customer is required');
        error.status = 400;
        throw error;
    }
    const user = await Users.findById(userId).select('role isBlocked');
    if (!user || user.role !== 'user' || user.isBlocked) {
        return null;
    }

    let membership = await Membership.findOne({ userId });
    if (membership) {
        return refreshMembership(membership);
    }

    const settings = await getSettings();
    const start = new Date();
    const expiry = addDuration(start, settings.trialDurationValue, settings.trialDurationUnit);
    membership = await Membership.create({
        membershipId: membershipCode(),
        userId,
        membershipType: 'trial',
        status: 'trial',
        trialUsed: true,
        trialStartDate: start,
        trialExpiryDate: expiry,
        trialDurationValue: settings.trialDurationValue,
        trialDurationUnit: settings.trialDurationUnit,
        history: [{
            action: 'trial_started',
            status: 'trial',
            startDate: start,
            expiryDate: expiry,
            note: `Free trial for ${settings.trialDurationValue} ${settings.trialDurationUnit}`
        }]
    });
    return membership;
}

async function ensureMembershipForUser(userId) {
    let membership = await Membership.findOne({ userId });
    if (!membership) {
        membership = await startTrialForUser(userId);
    }
    return refreshMembership(membership);
}

async function getActivePlan(membership) {
    if (!membership?.planId) return null;
    return MembershipPlan.findById(membership.planId);
}

async function serializeMembership(membership) {
    if (!membership) return null;
    await membership.populate([
        { path: 'userId', select: 'name email phoneNumber role' },
        { path: 'planId' }
    ]);
    const settings = await getSettings();
    const plan = membership.planId && membership.planId._id ? membership.planId : await getActivePlan(membership);
    const eligible = isEligible(membership);
    const expiry = currentExpiry(membership);
    const daysLeft = remainingDays(expiry);
    const useTrialBenefits = membership.membershipType !== 'paid' || membership.status === 'trial';
    const benefits = eligible
        ? {
            discountPercentage: useTrialBenefits
                ? Number(settings.defaultBenefits?.discountPercentage || 0)
                : Number(plan?.discountPercentage || 0),
            freeShipping: useTrialBenefits
                ? Boolean(settings.defaultBenefits?.freeShipping)
                : Boolean(plan?.freeShipping),
            exclusiveOffers: useTrialBenefits
                ? (settings.defaultBenefits?.exclusiveOffers || '')
                : (plan?.exclusiveOffers || ''),
            memberOnlyAccess: useTrialBenefits
                ? settings.defaultBenefits?.memberOnlyAccess !== false
                : Boolean(plan?.memberOnlyAccess),
            rewardPoints: useTrialBenefits
                ? Number(settings.defaultBenefits?.rewardPoints || 0)
                : Number(plan?.rewardPoints || 0)
        }
        : {
            discountPercentage: 0,
            freeShipping: false,
            exclusiveOffers: '',
            memberOnlyAccess: false,
            rewardPoints: 0
        };

    return {
        _id: membership._id,
        membershipId: membership.membershipId,
        user: membership.userId,
        userId: membership.userId?._id || membership.userId,
        plan,
        planId: plan?._id || membership.planId || null,
        membershipType: membership.membershipType,
        status: membership.status,
        trialUsed: membership.trialUsed,
        trialStartDate: membership.trialStartDate,
        trialExpiryDate: membership.trialExpiryDate,
        trialDurationValue: membership.trialDurationValue,
        trialDurationUnit: membership.trialDurationUnit,
        paidStartDate: membership.paidStartDate,
        paidExpiryDate: membership.paidExpiryDate,
        startDate: membership.status === 'trial' ? membership.trialStartDate : (membership.paidStartDate || membership.trialStartDate),
        expiryDate: expiry,
        remainingDays: daysLeft,
        eligible,
        benefits,
        rewardPoints: membership.rewardPoints || 0,
        paymentReference: membership.paymentReference,
        expiryWarning: eligible && daysLeft <= Number(settings.expiryWarningDays),
        history: membership.history || [],
        createdAt: membership.createdAt,
        updatedAt: membership.updatedAt
    };
}

function priceForProduct(product, serialized) {
    const regular = Number(product?.price) || 0;
    const selling = sellingPrice(product);
    const memberOnly = Boolean(product?.memberOnly);
    if (!serialized?.eligible) {
        return {
            regularPrice: regular,
            sellingPrice: selling,
            membershipPrice: selling,
            memberSavings: 0,
            memberOnly,
            locked: memberOnly
        };
    }
    const discount = Number(serialized.benefits?.discountPercentage || 0);
    let membershipPrice = selling;
    if (product?.memberPrice !== null && product?.memberPrice !== undefined && product?.memberPrice !== '') {
        membershipPrice = Math.min(selling, Number(product.memberPrice) || selling);
    }
    if (discount > 0) {
        membershipPrice = Math.min(membershipPrice, selling * (1 - discount / 100));
    }
    membershipPrice = roundMoney(Math.max(0, membershipPrice));
    return {
        regularPrice: regular,
        sellingPrice: selling,
        membershipPrice,
        memberSavings: roundMoney(Math.max(0, selling - membershipPrice)),
        memberOnly,
        locked: false
    };
}

async function quoteCart(userId, items = []) {
    const membership = userId ? await serializeMembership(await ensureMembershipForUser(userId)) : null;
    const lines = [];
    let subtotal = 0;
    let membershipSavings = 0;
    let quantity = 0;

    for (const item of items) {
        const productId = item.productId?._id || item.productId;
        const product = await Products.findById(productId);
        if (!product) continue;
        const qty = Math.max(1, Number(item.quantity) || 1);
        const priced = priceForProduct(product, membership);
        if (priced.locked) {
            const error = new Error(`${product.productName} is available only for active members`);
            error.status = 403;
            throw error;
        }
        const unit = membership?.eligible ? priced.membershipPrice : priced.sellingPrice;
        const lineTotal = roundMoney(unit * qty);
        subtotal += lineTotal;
        membershipSavings += roundMoney(priced.memberSavings * qty);
        quantity += qty;
        lines.push({
            productId: product._id,
            productName: product.productName,
            quantity: qty,
            selectedSize: item.selectedSize,
            regularPrice: priced.regularPrice,
            sellingPrice: priced.sellingPrice,
            unitPrice: unit,
            lineTotal,
            memberSavings: roundMoney(priced.memberSavings * qty)
        });
    }

    const appSettings = await appSettingsService.getSettings();
    const memberFreeShipping = Boolean(membership?.eligible && membership.benefits?.freeShipping);
    const storeFreeShipping = Number(appSettings.freeShippingMinAmount) > 0
        && subtotal >= Number(appSettings.freeShippingMinAmount);
    const deliveryCharge = memberFreeShipping || storeFreeShipping
        ? 0
        : quantity * Number(appSettings.deliveryChargePerItem ?? 100);
    return {
        membership,
        lines,
        subtotal: roundMoney(subtotal),
        membershipSavings: roundMoney(membershipSavings),
        deliveryCharge,
        totalCost: roundMoney(subtotal + deliveryCharge)
    };
}

function razorpayConfigured() {
    return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

async function createRazorpayOrder(amount, receipt) {
    const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
    const response = await axios.post('https://api.razorpay.com/v1/orders', {
        amount: Math.round(amount * 100),
        currency: 'INR',
        receipt,
        payment_capture: 1
    }, {
        headers: { Authorization: `Basic ${auth}` }
    });
    return response.data;
}

function verifyRazorpaySignature(orderId, paymentId, signature) {
    const expected = crypto
        .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');
    return expected === signature;
}

async function activatePaidMembership(membership, plan, payment) {
    const now = new Date();
    const stillPaid = membership.membershipType === 'paid' && membership.paidExpiryDate && new Date(membership.paidExpiryDate) > now;
    const base = stillPaid ? new Date(membership.paidExpiryDate) : now;
    const expiry = addDuration(base, plan.durationValue, plan.durationUnit);
    membership.planId = plan._id;
    membership.membershipType = 'paid';
    membership.status = 'active';
    membership.paidStartDate = stillPaid && membership.paidStartDate ? membership.paidStartDate : now;
    membership.paidExpiryDate = expiry;
    membership.paymentReference = payment.razorpayPaymentId || String(payment._id);
    membership.rewardPoints = Number(membership.rewardPoints || 0) + Number(plan.rewardPoints || 0);
    membership.cancelledAt = undefined;
    pushHistory(membership, {
        action: 'paid_activated',
        status: 'active',
        planId: plan._id,
        planName: plan.name,
        amount: payment.amount,
        paymentReference: membership.paymentReference,
        startDate: membership.paidStartDate,
        expiryDate: expiry
    });
    await membership.save();
    return membership;
}

module.exports = {
    addDuration,
    remainingDays,
    currentExpiry,
    isEligible,
    sellingPrice,
    getSettings,
    seedDefaultPlans,
    refreshMembership,
    expireDueMemberships,
    startTrialForUser,
    ensureMembershipForUser,
    serializeMembership,
    priceForProduct,
    quoteCart,
    razorpayConfigured,
    createRazorpayOrder,
    verifyRazorpaySignature,
    activatePaidMembership,
    Membership,
    MembershipPlan,
    MembershipPayment
};
