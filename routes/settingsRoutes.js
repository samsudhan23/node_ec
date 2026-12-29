const express = require('express');
const mongoose = require('mongoose');
const Users = require('../model/User');
const appSettingsService = require('../services/appSettingsService');

const router = express.Router();

function sendError(res, error) {
    const status = error.status || 500;
    return res.status(status).json({
        success: false,
        code: status,
        message: status === 500 ? 'Server Error' : error.message
    });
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
        req.user = user;
        return next();
    } catch (error) {
        return sendError(res, error);
    }
}

router.get('/settings', async (req, res) => {
    try {
        const settings = await appSettingsService.getSettings();
        return res.status(200).json({ success: true, code: 200, result: appSettingsService.serializePublic(settings) });
    } catch (error) {
        return sendError(res, error);
    }
});

router.get('/admin/settings', requireAdmin, async (req, res) => {
    try {
        const settings = await appSettingsService.getSettings();
        return res.status(200).json({
            success: true,
            code: 200,
            result: {
                ...appSettingsService.serialize(settings),
                integrations: appSettingsService.integrations()
            }
        });
    } catch (error) {
        return sendError(res, error);
    }
});

router.put('/admin/settings', requireAdmin, async (req, res) => {
    try {
        const settings = await appSettingsService.getSettings();
        Object.assign(settings, appSettingsService.sanitize(req.body || {}, settings));
        await settings.save();
        return res.status(200).json({
            success: true,
            code: 200,
            result: {
                ...appSettingsService.serialize(settings),
                integrations: appSettingsService.integrations()
            }
        });
    } catch (error) {
        return sendError(res, error);
    }
});

module.exports = router;
