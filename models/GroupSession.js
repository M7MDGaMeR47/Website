const mongoose = require('mongoose');

const GroupSessionSchema = new mongoose.Schema({
    mentor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true },
    topic: { type: String, default: '' },
    goalType: { type: String, default: 'General Guidance' },
    scheduledAt: { type: Date, required: true },
    durationMinutes: { type: Number, default: 60 },
    maxSpots: { type: Number, default: 8, min: 2 },
    participants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    status: {
        type: String,
        enum: ['open', 'full', 'cancelled', 'completed'],
        default: 'open'
    }
}, { timestamps: true });

module.exports = mongoose.model('GroupSession', GroupSessionSchema);
