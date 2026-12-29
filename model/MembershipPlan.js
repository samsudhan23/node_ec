const mongoose = require('mongoose');

const membershipPlanSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    durationValue: { type: Number, required: true, min: 1 },
    durationUnit: { type: String, enum: ['days', 'months'], default: 'months' },
    discountPercentage: { type: Number, default: 0, min: 0, max: 90 },
    freeShipping: { type: Boolean, default: false },
    exclusiveOffers: { type: String, default: '' },
    memberOnlyAccess: { type: Boolean, default: true },
    rewardPoints: { type: Number, default: 0, min: 0 },
    description: { type: String, default: '' },
    isActive: { type: Boolean, default: true }
}, { timestamps: true });

membershipPlanSchema.index({ name: 1 }, { unique: true });

module.exports = mongoose.model('membershipplans', membershipPlanSchema);
