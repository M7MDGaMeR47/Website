const mongoose = require('mongoose');

const BookingSchema = new mongoose.Schema({
    student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    mentor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, default: 'Mentorship Session' },
    goalType: { type: String, default: 'General Guidance' },
    meetingMode: { type: String, enum: ['video', 'audio'], default: 'video' },
    scheduledAt: { type: Date, default: null },
    durationMinutes: { type: Number, default: 45 },
    amountDZD: { type: Number, default: 0 },
    payment: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment', default: null },
    paymentStatus: {
        type: String,
        enum: ['unpaid', 'escrow_hold', 'released', 'refunded'],
        default: 'unpaid'
    },
    status: {
        type: String,
        enum: ['pending', 'accepted', 'waitlist', 'completed', 'rejected', 'cancelled'],
        default: 'pending'
    },
    notes: { type: String, default: '' }
}, { timestamps: true });

module.exports = mongoose.model('Booking', BookingSchema);
