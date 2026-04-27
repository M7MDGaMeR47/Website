const mongoose = require('mongoose');

const NotificationSchema = new mongoose.Schema({
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: ['message', 'admin'], required: true, index: true },
    title: { type: String, required: true, trim: true },
    body: { type: String, default: '' },
    isRead: { type: Boolean, default: false, index: true },
    readAt: { type: Date, default: null },
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    audience: { type: String, enum: ['all', 'students', 'mentors', 'individual'], default: 'individual' },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true });

module.exports = mongoose.model('Notification', NotificationSchema);
