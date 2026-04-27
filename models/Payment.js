const mongoose = require('mongoose');

const PaymentSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    mentor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null },
    type: {
        type: String,
        enum: ['wallet_topup', 'booking_escrow', 'call_payment'],
        required: true
    },
    amountDZD: { type: Number, required: true, min: 1 },
    commissionRate: { type: Number, default: 0 },
    commissionAmountDZD: { type: Number, default: 0 },
    mentorNetAmountDZD: { type: Number, default: 0 },
    method: {
        type: String,
        enum: ['card', 'paypal', 'bank_transfer', 'baridimob', 'ccp', 'wallet'],
        default: 'card'
    },
    provider: { type: String, default: 'manual' },
    providerTransactionId: { type: String, default: '' },
    status: {
        type: String,
        enum: ['initiated', 'completed', 'escrow_hold', 'released', 'refunded', 'failed'],
        default: 'initiated'
    },
    reference: { type: String, required: true, unique: true },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    releasedAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.model('Payment', PaymentSchema);
