const mongoose = require('mongoose');

const membershipSettingsSchema = new mongoose.Schema({
    key: { type: String, default: 'default', unique: true },
    trialDurationValue: { type: Number, default: 7, min: 1 },
    trialDurationUnit: { type: String, enum: ['days', 'months'], default: 'days' },
    expiryWarningDays: { type: Number, default: 3, min: 1 },
    pendingPaymentTimeoutMinutes: { type: Number, default: 30, min: 1 },
    defaultBenefits: {
        discountPercentage: { type: Number, default: 10, min: 0, max: 90 },
        freeShipping: { type: Boolean, default: true },
        memberOnlyAccess: { type: Boolean, default: true },
        exclusiveOffers: { type: String, default: 'Early access to sales and member-only drops.' },
        rewardPoints: { type: Number, default: 50, min: 0 }
    }
}, { timestamps: true });

module.exports = mongoose.model('membershipsettings', membershipSettingsSchema);
