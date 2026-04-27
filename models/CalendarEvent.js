const mongoose = require('mongoose');

const CalendarEventSchema = new mongoose.Schema({
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true },
    sessionType: { type: String, enum: ['private', 'group'], default: 'private' },
    scheduledAt: { type: Date, required: true, index: true },
    durationMinutes: { type: Number, default: 45, min: 15, max: 480 },
    status: {
        type: String,
        enum: ['scheduled', 'cancelled', 'completed'],
        default: 'scheduled'
    },
    sourceType: {
        type: String,
        enum: ['manual', 'booking', 'groupSession'],
        default: 'manual'
    },
    sourceId: { type: mongoose.Schema.Types.ObjectId, default: undefined, index: true },
    editable: { type: Boolean, default: true },
    counterpart: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    counterpartName: { type: String, default: '' },
    notes: { type: String, default: '' }
}, { timestamps: true });

CalendarEventSchema.index(
    { owner: 1, sourceType: 1, sourceId: 1 },
    {
        unique: true,
        partialFilterExpression: {
            sourceId: { $exists: true }
        }
    }
);

module.exports = mongoose.model('CalendarEvent', CalendarEventSchema);
