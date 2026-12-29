const mongoose = require('mongoose');

const historySchema = new mongoose.Schema({
    action: { type: String, required: true },
    status: { type: String },
    planId: { type: mongoose.Schema.Types.ObjectId, ref: 'membershipplans' },
    planName: { type: String },
    amount: { type: Number },
    paymentReference: { type: String },
    startDate: { type: Date },
    expiryDate: { type: Date },
    note: { type: String },
    createdAt: { type: Date, default: Date.now }
}, { _id: false });

const membershipSchema = new mongoose.Schema({
    membershipId: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'users', required: true, unique: true },
    planId: { type: mongoose.Schema.Types.ObjectId, ref: 'membershipplans', default: null },
    membershipType: { type: String, enum: ['trial', 'paid'], default: 'trial' },
    status: {
        type: String,
        enum: ['trial', 'active', 'expired', 'cancelled', 'pending_payment'],
        default: 'trial'
    },
    trialUsed: { type: Boolean, default: false },
    trialStartDate: { type: Date },
    trialExpiryDate: { type: Date },
    trialDurationValue: { type: Number },
    trialDurationUnit: { type: String, enum: ['days', 'months'] },
    paidStartDate: { type: Date },
    paidExpiryDate: { type: Date },
    paymentReference: { type: String },
    rewardPoints: { type: Number, default: 0 },
    cancelledAt: { type: Date },
    history: { type: [historySchema], default: [] }
}, { timestamps: true });

membershipSchema.index({ status: 1, trialExpiryDate: 1, paidExpiryDate: 1 });

module.exports = mongoose.model('memberships', membershipSchema);
