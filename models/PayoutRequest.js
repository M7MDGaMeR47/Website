const mongoose = require('mongoose');

const PayoutRequestSchema = new mongoose.Schema({
    mentor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    amountDZD: { type: Number, required: true, min: 1 },
    method: {
        type: String,
        enum: ['baridimob', 'ccp', 'bank_transfer', 'paypal'],
        required: true
    },
    destination: { type: String, default: '', trim: true },
    note: { type: String, default: '', trim: true, maxlength: 1000 },
    status: {
        type: String,
        enum: ['pending', 'approved', 'rejected', 'paid'],
        default: 'pending'
    },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.model('PayoutRequest', PayoutRequestSchema);
