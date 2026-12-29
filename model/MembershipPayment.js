const mongoose = require('mongoose');

const membershipPaymentSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'users', required: true },
    membershipId: { type: mongoose.Schema.Types.ObjectId, ref: 'memberships', required: true },
    planId: { type: mongoose.Schema.Types.ObjectId, ref: 'membershipplans', required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'INR' },
    status: {
        type: String,
        enum: ['pending', 'paid', 'failed', 'cancelled'],
        default: 'pending'
    },
    gateway: { type: String, enum: ['razorpay', 'server'], default: 'server' },
    razorpayOrderId: { type: String },
    razorpayPaymentId: { type: String },
    razorpaySignature: { type: String },
    verifyTokenHash: { type: String },
    failureReason: { type: String },
    paidAt: { type: Date }
}, { timestamps: true });

membershipPaymentSchema.index({ userId: 1, createdAt: -1 });
membershipPaymentSchema.index({ razorpayOrderId: 1 }, { unique: true, sparse: true });
membershipPaymentSchema.index({ razorpayPaymentId: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('membershippayments', membershipPaymentSchema);
