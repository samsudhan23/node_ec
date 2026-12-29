const express = require('express');
const mongoose = require('mongoose');
const Users = require('../model/User');
const Orders = require('../model/placeOrderModel');
const { parseDashboardQuery } = require('../utils/dashboardRange');
const dashboard = require('../services/dashboardService');
const appSettingsService = require('../services/appSettingsService');

const router = express.Router();

function ensureDashboardIndexes() {
    Orders.collection.createIndex({ placedAt: 1, orderStatus: 1, paymentStatus: 1 }).catch(() => {});
    Orders.collection.createIndex({ userId: 1, paymentStatus: 1 }).catch(() => {});
    Users.collection.createIndex({ role: 1, createdAt: 1 }).catch(() => {});
    const Membership = require('../model/Membership');
    const MembershipPayment = require('../model/MembershipPayment');
    Membership.collection.createIndex({ status: 1, createdAt: 1 }).catch(() => {});
    MembershipPayment.collection.createIndex({ status: 1, paidAt: 1 }).catch(() => {});
}

if (mongoose.connection.readyState === 1) {
    ensureDashboardIndexes();
} else {
    mongoose.connection.once('connected', ensureDashboardIndexes);
}

async function requireAdmin(req, res, next) {
    try {
        const userId = req.headers['x-user-id'];
        if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(401).json({ success: false, code: 401, message: 'Admin authentication required' });
        }
        const user = await Users.findById(userId).select('role isBlocked');
        if (!user || user.isBlocked || user.role !== 'admin') {
            return res.status(403).json({ success: false, code: 403, message: 'Admin access only' });
        }
        return next();
    } catch (error) {
        return res.status(500).json({ success: false, code: 500, message: 'Server Error' });
    }
}

function sendError(res, error) {
    const status = error.status || 500;
    return res.status(status).json({
        success: false,
        code: status,
        message: status === 500 ? 'Server Error' : error.message
    });
}

function handle(loader) {
    return async (req, res) => {
        try {
            const settings = await appSettingsService.getSettings();
            const query = parseDashboardQuery({
                ...req.query,
                lowStock: req.query.lowStock || settings.lowStockThreshold
            });
            const result = await loader(query);
            return res.status(200).json({ success: true, code: 200, result });
        } catch (error) {
            return sendError(res, error);
        }
    };
}

router.get('/admin/dashboard/summary', requireAdmin, handle(dashboard.getSummary));
router.get('/admin/dashboard/sales', requireAdmin, handle(dashboard.getSales));
router.get('/admin/dashboard/orders', requireAdmin, handle(dashboard.getOrders));
router.get('/admin/dashboard/products', requireAdmin, handle(dashboard.getProducts));
router.get('/admin/dashboard/inventory', requireAdmin, handle(dashboard.getInventory));
router.get('/admin/dashboard/customers', requireAdmin, handle(dashboard.getCustomers));
router.get('/admin/dashboard/payments', requireAdmin, handle(dashboard.getPayments));
router.get('/admin/dashboard/insights', requireAdmin, handle(dashboard.getInsights));
router.get('/admin/dashboard/membership', requireAdmin, handle(dashboard.getMembership));
router.get('/admin/dashboard', requireAdmin, handle(dashboard.getDashboard));

module.exports = router;
