require('dotenv').config();
const http = require('http');
const express = require('express');
const { Server: SocketIOServer } = require('socket.io');
const nodemailer = require('nodemailer');
const cors = require('cors');
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Stripe = require('stripe');
const multer = require('multer');
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const User = require('./models/User');
const Message = require('./models/Message');
const Booking = require('./models/Booking');
const Payment = require('./models/Payment');
const Rating = require('./models/Rating');
const PayoutRequest = require('./models/PayoutRequest');
const GroupSession = require('./models/GroupSession');
const Notification = require('./models/Notification');
const CalendarEvent = require('./models/CalendarEvent');

const app = express();
const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
});
const onlineUsers = new Map();
const exchangeRateCache = {
    rate: null,
    source: '',
    fetchedAt: 0
};

app.use(cors());
app.use(express.json({
    limit: '10mb',
    verify: (req, res, buf) => {
        if (req.originalUrl === '/api/payments/stripe/webhook') {
            req.rawBody = buf.toString();
        }
    }
}));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Serve static files from the current directory
app.use(express.static(__dirname));

// Transporter setup
const transporter = nodemailer.createTransport({
    service: 'gmail', // Standard Gmail service
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

const PLATFORM_COMMISSION_RATE = Number(process.env.PLATFORM_COMMISSION_RATE || 0.15);
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

function generatePaymentReference(prefix = 'PAY') {
    const timestamp = Date.now().toString(36).toUpperCase();
    const random = Math.random().toString(36).slice(2, 8).toUpperCase();
    return `${prefix}-${timestamp}-${random}`;
}

function escapeRegex(input = '') {
    return String(input).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function uniqueStrings(values = []) {
    return Array.from(
        new Set(
            values
                .filter(Boolean)
                .map((value) => String(value).trim())
                .filter(Boolean)
        )
    );
}

function buildAvatarUrl(name = 'User') {
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'U')}&background=random&color=fff&size=150`;
}

function getUserLanguages(user = {}) {
    return uniqueStrings([user.spokenLanguage, ...(user.languages || [])]);
}

function serializeUser(user) {
    if (!user) return null;
    const plain = typeof user.toObject === 'function' ? user.toObject() : user;
    const languages = getUserLanguages(plain);
    const sessionPricing = getSessionPricing(plain);

    return {
        _id: plain._id,
        name: plain.name,
        email: plain.email,
        role: plain.role,
        avatar: plain.avatar || buildAvatarUrl(plain.name),
        country: plain.country || '',
        spokenLanguage: plain.spokenLanguage || '',
        languages,
        specialty: plain.specialty || '',
        hourlyRate: plain.hourlyRate || 0,
        isDocumentVerified: !!plain.isDocumentVerified,
        totalSessions: plain.totalSessions || 0,
        totalEarningsDZD: plain.totalEarningsDZD || 0,
        responseTime: plain.responseTime || '',
        isOnline: !!plain.isOnline,
        bio: plain.bio || '',
        institution: plain.institution || '',
        yearsAbroad: plain.yearsAbroad || 0,
        expertise: plain.expertise || [],
        pricingPackages: plain.pricingPackages || [],
        availability: plain.availability || { timezone: 'Africa/Lagos', slots: [] },
        policies: plain.policies || {},
        portfolio: plain.portfolio || [],
        freeIntroSession: plain.freeIntroSession !== false,
        walletBalance: plain.walletBalance || 0,
        transactions: plain.transactions || [],
        sessionPricing,
        paymentProfile: plain.paymentProfile || {},
        rating: plain.rating || 0,
        reviewsCount: plain.reviewsCount || 0,
        studentsHelped: plain.studentsHelped || 0,
        completionRate: plain.completionRate || 0,
        successRate: plain.successRate || 0,
        signInProviders: uniqueStrings(plain.signInProviders || ['email']),
        applicationStatus: plain.applicationStatus || 'Pending',
        adminRemarks: plain.adminRemarks || ''
    };
}

function serializeMentor(mentor) {
    const user = serializeUser(mentor);
    const availabilitySlots = user?.availability?.slots || [];
    return {
        _id: user._id,
        name: user.name,
        avatar: user.avatar,
        country: user.country,
        spokenLanguage: user.spokenLanguage,
        languages: user.languages,
        specialty: user.specialty,
        hourlyRate: user.hourlyRate,
        sessionPricing: user.sessionPricing,
        freeIntroSession: user.freeIntroSession,
        isDocumentVerified: user.isDocumentVerified,
        institution: user.institution,
        rating: user.rating,
        reviewsCount: user.reviewsCount,
        availability: user.availability,
        availabilitySummary: availabilitySlots.length
            ? `${availabilitySlots.length} slot${availabilitySlots.length > 1 ? 's' : ''} set`
            : 'Availability not set',
        bio: user.bio
    };
}

function issueAuthToken(user) {
    return jwt.sign(
        { userId: user._id, role: user.role },
        process.env.SESSION_SECRET || 'abroadly_secure_secret',
        { expiresIn: '7d' }
    );
}

function getDashboardPath(role) {
    return role === 'mentor' ? 'mentor-dashboard.html' : 'user-dashboard.html';
}

function getBaseUrl(req) {
    return process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
}

function clampNumber(value, min, max, fallback) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback;
    return Math.min(max, Math.max(min, numeric));
}

function getSessionPricing(user = {}) {
    const pricing = user.sessionPricing || {};
    const durationMinutes = clampNumber(pricing.durationMinutes || 60, 15, 240, 60);
    const amountDZD = Math.max(0, Number(pricing.amountDZD || user.hourlyRate || 0));
    const amountUSD = Math.max(0, Number(pricing.amountUSD || 0));
    const exchangeRate = Math.max(0, Number(pricing.exchangeRate || 0));

    return {
        amountUSD,
        amountDZD,
        durationMinutes,
        exchangeRate,
        exchangeRateSource: pricing.exchangeRateSource || '',
        exchangeRateFetchedAt: pricing.exchangeRateFetchedAt || null
    };
}

function getBookableSessionPrice(mentor = {}) {
    const pricing = getSessionPricing(mentor);
    const amountDZD = Math.round(Number(pricing.amountDZD || mentor.hourlyRate || 0));
    return {
        ...pricing,
        amountDZD
    };
}

async function getUsdDzdExchangeRate({ forceRefresh = false } = {}) {
    const overrideRate = Number(process.env.USD_DZD_RATE_OVERRIDE || 0);
    const cacheAgeMs = Date.now() - exchangeRateCache.fetchedAt;
    if (!forceRefresh && exchangeRateCache.rate && cacheAgeMs < 15 * 60 * 1000) {
        return {
            rate: exchangeRateCache.rate,
            source: exchangeRateCache.source,
            fetchedAt: new Date(exchangeRateCache.fetchedAt)
        };
    }

    const primaryUrl = process.env.EXCHANGE_RATE_API_URL || 'https://open.er-api.com/v6/latest/USD';
    try {
        const response = await fetch(primaryUrl);
        if (!response.ok) {
            throw new Error(`Exchange rate request failed with status ${response.status}.`);
        }

        const payload = await response.json();
        const rate = Number(payload?.rates?.DZD || payload?.conversion_rates?.DZD);
        if (!Number.isFinite(rate) || rate <= 0) {
            throw new Error('USD to DZD rate is unavailable from the configured provider.');
        }

        exchangeRateCache.rate = rate;
        exchangeRateCache.source = payload?.provider || payload?.documentation || primaryUrl;
        exchangeRateCache.fetchedAt = Date.now();

        return {
            rate,
            source: exchangeRateCache.source,
            fetchedAt: new Date(exchangeRateCache.fetchedAt)
        };
    } catch (error) {
        if (overrideRate > 0) {
            return {
                rate: overrideRate,
                source: 'USD_DZD_RATE_OVERRIDE',
                fetchedAt: new Date()
            };
        }
        throw error;
    }
}

function emitToUser(userId, eventName, payload = {}) {
    if (!userId) return;
    const socketId = onlineUsers.get(String(userId));
    if (socketId) {
        io.to(socketId).emit(eventName, payload);
    }
}

function emitRealtimeRefresh(userIds = [], reason = 'refresh') {
    const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean).map((userId) => String(userId))));
    uniqueUserIds.forEach((userId) => {
        emitToUser(userId, 'dashboard-refresh', { reason, at: new Date().toISOString() });
    });
}

function parseScheduledAt(body = {}) {
    if (body.scheduledAt) {
        const direct = new Date(body.scheduledAt);
        if (!Number.isNaN(direct.getTime())) return direct;
    }

    if (body.date && body.time && body.date !== 'TBD' && body.time !== 'TBD') {
        const combined = new Date(`${body.date}T${body.time}`);
        if (!Number.isNaN(combined.getTime())) return combined;
    }

    return null;
}

function serializeNotification(notification) {
    const item = typeof notification.toObject === 'function' ? notification.toObject() : notification;
    return {
        _id: item._id,
        type: item.type,
        title: item.title,
        body: item.body,
        isRead: !!item.isRead,
        readAt: item.readAt,
        createdAt: item.createdAt,
        metadata: item.metadata || {},
        audience: item.audience || 'individual'
    };
}

async function createMessageNotification({ receiverId, sender, message }) {
    if (!receiverId || !sender || !message) return null;
    const notification = await Notification.create({
        user: receiverId,
        type: 'message',
        title: `New message from ${sender.name || 'Someone'}`,
        body: message.content,
        message: message._id,
        audience: 'individual',
        metadata: {
            otherUserId: String(sender._id),
            senderName: sender.name || 'Someone'
        }
    });
    emitRealtimeRefresh([receiverId], 'message-notification');
    return notification;
}

async function markThreadNotificationsAsRead(userId, otherUserId) {
    if (!userId || !otherUserId) return;
    await Notification.updateMany(
        {
            user: userId,
            type: 'message',
            isRead: false,
            'metadata.otherUserId': String(otherUserId)
        },
        {
            $set: {
                isRead: true,
                readAt: new Date()
            }
        }
    );
    emitRealtimeRefresh([userId], 'notifications-read');
}

async function broadcastAdminNotification({ title, body, audience = 'all' }) {
    const query = {};
    if (audience === 'students') query.role = 'student';
    if (audience === 'mentors') query.role = 'mentor';

    const users = await User.find(query).select('_id');
    if (!users.length) return 0;

    await Notification.insertMany(
        users.map((user) => ({
            user: user._id,
            type: 'admin',
            title,
            body,
            audience,
            metadata: { source: 'admin_broadcast' }
        }))
    );

    emitRealtimeRefresh(users.map((user) => user._id), 'admin-notification');

    return users.length;
}

async function upsertCalendarEntry(filter, payload) {
    return CalendarEvent.findOneAndUpdate(
        filter,
        { $set: payload },
        { new: true, upsert: true, setDefaultsOnInsert: true }
    );
}

async function removeCalendarEntries(sourceType, sourceId) {
    if (!sourceType || !sourceId) return;
    await CalendarEvent.deleteMany({ sourceType, sourceId });
}

async function syncBookingCalendarEvents(bookingRecord) {
    if (!bookingRecord?._id) return;

    const booking = typeof bookingRecord.populate === 'function'
        ? bookingRecord
        : await Booking.findById(bookingRecord._id);

    if (!booking) return;

    const terminalStates = ['cancelled', 'rejected'];
    if (!booking.scheduledAt || terminalStates.includes(booking.status)) {
        await removeCalendarEntries('booking', booking._id);
        return;
    }

    const participants = await User.find({ _id: { $in: [booking.student, booking.mentor] } }).select('name');
    const student = participants.find((item) => String(item._id) === String(booking.student));
    const mentor = participants.find((item) => String(item._id) === String(booking.mentor));
    const shared = {
        title: booking.title || 'Private session',
        sessionType: 'private',
        scheduledAt: booking.scheduledAt,
        durationMinutes: booking.durationMinutes || 45,
        status: booking.status === 'completed' ? 'completed' : 'scheduled',
        sourceType: 'booking',
        sourceId: booking._id,
        editable: true,
        notes: booking.notes || ''
    };

    await upsertCalendarEntry(
        { owner: booking.student, sourceType: 'booking', sourceId: booking._id },
        {
            ...shared,
            owner: booking.student,
            counterpart: booking.mentor,
            counterpartName: mentor?.name || 'Mentor'
        }
    );

    await upsertCalendarEntry(
        { owner: booking.mentor, sourceType: 'booking', sourceId: booking._id },
        {
            ...shared,
            owner: booking.mentor,
            counterpart: booking.student,
            counterpartName: student?.name || 'Student'
        }
    );
}

async function syncGroupSessionCalendarEvents(groupRecord) {
    if (!groupRecord?._id) return;

    const group = await GroupSession.findById(groupRecord._id)
        .populate('mentor', 'name')
        .populate('participants', 'name');

    if (!group) return;

    if (!group.scheduledAt || group.status === 'cancelled') {
        await removeCalendarEntries('groupSession', group._id);
        return;
    }

    const participantIds = (group.participants || []).map((participant) => participant._id);
    const activeOwnerIds = [group.mentor?._id, ...participantIds].filter(Boolean);
    const shared = {
        title: group.title || 'Group session',
        sessionType: 'group',
        scheduledAt: group.scheduledAt,
        durationMinutes: group.durationMinutes || 60,
        status: group.status === 'completed' ? 'completed' : 'scheduled',
        sourceType: 'groupSession',
        sourceId: group._id,
        editable: true,
        notes: group.topic || group.goalType || ''
    };

    if (group.mentor?._id) {
        await upsertCalendarEntry(
            { owner: group.mentor._id, sourceType: 'groupSession', sourceId: group._id },
            {
                ...shared,
                owner: group.mentor._id,
                counterpartName: `${group.participants.length} participant${group.participants.length === 1 ? '' : 's'}`
            }
        );
    }

    for (const participant of group.participants || []) {
        await upsertCalendarEntry(
            { owner: participant._id, sourceType: 'groupSession', sourceId: group._id },
            {
                ...shared,
                owner: participant._id,
                counterpart: group.mentor?._id || null,
                counterpartName: group.mentor?.name || 'Mentor'
            }
        );
    }

    await CalendarEvent.deleteMany({
        sourceType: 'groupSession',
        sourceId: group._id,
        owner: { $nin: activeOwnerIds }
    });
}

async function syncMentorDerivedStats(mentorId) {
    if (!mentorId) return null;

    const [mentor, activeBookings, activeGroups, releasedPayments, mentorRatings] = await Promise.all([
        User.findById(mentorId),
        Booking.find({
            mentor: mentorId,
            status: { $in: ['accepted', 'completed'] }
        }).select('student'),
        GroupSession.find({
            mentor: mentorId,
            status: { $in: ['open', 'full', 'completed'] }
        }).select('participants status'),
        Payment.find({
            mentor: mentorId,
            status: { $in: ['released', 'completed'] }
        }).select('mentorNetAmountDZD type'),
        Rating.find({ reviewee: mentorId }).select('rating')
    ]);

    if (!mentor) return null;

    const helpedStudents = new Set();
    activeBookings.forEach((booking) => {
        if (booking.student) helpedStudents.add(String(booking.student));
    });

    let groupSessionsCount = 0;
    activeGroups.forEach((group) => {
        const participants = Array.isArray(group.participants) ? group.participants : [];
        if (participants.length > 0 || group.status === 'completed') {
            groupSessionsCount += 1;
        }
        participants.forEach((participantId) => helpedStudents.add(String(participantId)));
    });

    mentor.studentsHelped = helpedStudents.size;
    mentor.totalSessions = activeBookings.length + groupSessionsCount;
    mentor.totalEarningsDZD = releasedPayments.reduce(
        (sum, payment) => sum + Math.max(0, Number(payment.mentorNetAmountDZD || 0)),
        0
    );
    mentor.reviewsCount = mentorRatings.length;
    mentor.rating = mentorRatings.length
        ? Number(
            (
                mentorRatings.reduce((sum, item) => sum + Math.max(0, Number(item.rating || 0)), 0) /
                mentorRatings.length
            ).toFixed(1)
        )
        : 0;
    await mentor.save();
    return mentor;
}

async function buildFinancialSummary(userId) {
    const user = await User.findById(userId).select('-password');
    if (!user) return null;

    const paymentsQuery = user.role === 'mentor'
        ? { $or: [{ mentor: user._id }, { user: user._id }] }
        : { user: user._id };

    const payments = await Payment.find(paymentsQuery)
        .populate('booking', 'title status scheduledAt durationMinutes')
        .sort({ createdAt: -1 });

    const incomingStatuses = new Set(['released', 'completed']);
    const mentorPayouts = payments.filter(
        (payment) => String(payment.mentor || '') === String(user._id) && incomingStatuses.has(payment.status)
    );
    const escrowPayments = payments.filter(
        (payment) => String(payment.mentor || '') === String(user._id) && payment.status === 'escrow_hold'
    );

    const totalIncomeDZD = mentorPayouts.reduce(
        (sum, payment) => sum + Math.max(0, Number(payment.mentorNetAmountDZD || payment.amountDZD || 0)),
        0
    );
    const sessionsRevenueDZD = mentorPayouts
        .filter((payment) => ['booking_escrow', 'call_payment'].includes(payment.type))
        .reduce((sum, payment) => sum + Math.max(0, Number(payment.mentorNetAmountDZD || payment.amountDZD || 0)), 0);
    const pendingClearanceDZD = escrowPayments.reduce(
        (sum, payment) => sum + Math.max(0, Number(payment.amountDZD || 0)),
        0
    );

    const payoutQuery = { mentor: user._id };
    const payoutRequests = user.role === 'mentor'
        ? await PayoutRequest.find(payoutQuery).sort({ createdAt: -1 })
        : [];
    const reservedPayoutAmountDZD = payoutRequests
        .filter((item) => ['pending', 'approved', 'paid'].includes(item.status))
        .reduce((sum, item) => sum + Math.max(0, Number(item.amountDZD || 0)), 0);
    const availableForWithdrawalDZD = Math.max(0, totalIncomeDZD - reservedPayoutAmountDZD);

    return {
        user: serializeUser(user),
        metrics: {
            totalIncomeDZD,
            sessionsRevenueDZD,
            pendingClearanceDZD,
            walletBalanceDZD: Number(user.walletBalance || 0),
            availableForWithdrawalDZD
        },
        payments: payments.map((payment) => ({
            _id: payment._id,
            type: payment.type,
            status: payment.status,
            amountDZD: payment.amountDZD,
            commissionAmountDZD: payment.commissionAmountDZD || 0,
            mentorNetAmountDZD: payment.mentorNetAmountDZD || 0,
            method: payment.method,
            provider: payment.provider,
            reference: payment.reference,
            providerTransactionId: payment.providerTransactionId,
            createdAt: payment.createdAt,
            updatedAt: payment.updatedAt,
            booking: payment.booking,
            metadata: payment.metadata || {}
        })),
        payoutRequests: payoutRequests.map((item) => ({
            _id: item._id,
            amountDZD: item.amountDZD,
            method: item.method,
            destination: item.destination,
            status: item.status,
            note: item.note,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt
        }))
    };
}

async function buildLandingStats() {
    const [verifiedMentors, students, mentorsWithRating, bookings, groupSessions] = await Promise.all([
        User.countDocuments({ role: 'mentor', isVerified: true, applicationStatus: 'Approved' }),
        User.find({ role: 'student' }).select('_id'),
        User.find({ role: 'mentor', rating: { $gt: 0 } }).select('rating reviewsCount'),
        Booking.find().select('student status'),
        GroupSession.find({ status: { $in: ['open', 'full', 'completed'] } }).select('participants')
    ]);

    const guidedStudents = new Set(students.map((student) => String(student._id)));
    bookings.forEach((booking) => {
        if (booking.student) guidedStudents.add(String(booking.student));
    });
    groupSessions.forEach((group) => {
        (group.participants || []).forEach((participantId) => guidedStudents.add(String(participantId)));
    });

    const acceptedBookings = bookings.filter((booking) => ['accepted', 'completed'].includes(booking.status)).length;
    const acceptanceRate = bookings.length ? Math.round((acceptedBookings / bookings.length) * 100) : null;
    const totalReviewCount = mentorsWithRating.reduce((sum, mentor) => {
        return sum + Math.max(0, Number(mentor.reviewsCount || 0));
    }, 0);
    const weightedRatingSum = mentorsWithRating.reduce((sum, mentor) => {
        const rating = Math.max(0, Number(mentor.rating || 0));
        const reviewCount = Math.max(0, Number(mentor.reviewsCount || 0));
        return sum + (rating * reviewCount);
    }, 0);
    const averageRating = totalReviewCount > 0
        ? Number((weightedRatingSum / totalReviewCount).toFixed(1))
        : null;

    return {
        studentsGuided: guidedStudents.size,
        acceptanceRate,
        verifiedMentors,
        averageRating
    };
}

async function refundBookingEscrow(booking) {
    if (!booking?.payment) return;
    const payment = await Payment.findById(booking.payment);
    if (!payment || payment.status !== 'escrow_hold') return;

    const student = await User.findById(booking.student);
    if (student) {
        student.walletBalance += payment.amountDZD;
        student.transactions.push({
            amount: payment.amountDZD,
            type: 'credit',
            description: `Refund for booking ${booking._id}`,
            date: new Date()
        });
        await student.save();
    }

    payment.status = 'refunded';
    payment.refundedAt = new Date();
    await payment.save();
    booking.paymentStatus = 'refunded';
    await syncMentorDerivedStats(booking.mentor);
    emitRealtimeRefresh([booking.student, booking.mentor], 'booking-refunded');
}

async function releaseBookingEscrow(booking) {
    if (!booking?.payment) return;
    const payment = await Payment.findById(booking.payment);
    if (!payment || payment.status !== 'escrow_hold') return;

    const mentor = await User.findById(booking.mentor);
    if (!mentor) return;

    const commissionAmount = Math.round(payment.amountDZD * payment.commissionRate);
    const mentorNetAmount = payment.amountDZD - commissionAmount;

    mentor.totalEarningsDZD += mentorNetAmount;
    mentor.transactions.push({
        amount: mentorNetAmount,
        type: 'credit',
        description: `Escrow released for booking ${booking._id}`,
        date: new Date()
    });
    await mentor.save();

    payment.commissionAmountDZD = commissionAmount;
    payment.mentorNetAmountDZD = mentorNetAmount;
    payment.status = 'released';
    payment.releasedAt = new Date();
    await payment.save();

    booking.paymentStatus = 'released';
    await syncMentorDerivedStats(booking.mentor);
    emitRealtimeRefresh([booking.student, booking.mentor], 'booking-released');
}

function buildOAuthState(payload) {
    return jwt.sign(
        payload,
        process.env.SESSION_SECRET || 'abroadly_secure_secret',
        { expiresIn: '10m' }
    );
}

function readOAuthState(state) {
    return jwt.verify(state, process.env.SESSION_SECRET || 'abroadly_secure_secret');
}

function getOAuthConfig(provider) {
    if (provider === 'google') {
        return {
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET
        };
    }

    if (provider === 'facebook') {
        return {
            clientId: process.env.FACEBOOK_APP_ID,
            clientSecret: process.env.FACEBOOK_APP_SECRET
        };
    }

    return null;
}

async function upsertOAuthUser({ provider, providerId, email, name, avatar }) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!normalizedEmail) {
        throw new Error(`${provider} did not return an email address for this account.`);
    }

    let user = await User.findOne({
        socialAccounts: { $elemMatch: { provider, providerId } }
    });

    if (!user && normalizedEmail) {
        user = await User.findOne({ email: normalizedEmail });
    }

    if (!user) {
        user = new User({
            name: name || 'Abroadly User',
            email: normalizedEmail,
            password: '',
            role: 'student',
            avatar: avatar || buildAvatarUrl(name),
            isVerified: true,
            applicationStatus: 'Approved',
            country: '',
            spokenLanguage: '',
            languages: [],
            signInProviders: [provider],
            socialAccounts: [{
                provider,
                providerId,
                email: normalizedEmail
            }]
        });
    } else {
        user.name = user.name || name || 'Abroadly User';
        user.avatar = user.avatar || avatar || buildAvatarUrl(user.name);
        user.isVerified = true;
        user.signInProviders = uniqueStrings([...(user.signInProviders || []), provider]);

        const existingAccount = (user.socialAccounts || []).find((account) => account.provider === provider);
        if (existingAccount) {
            existingAccount.providerId = providerId;
            existingAccount.email = normalizedEmail || existingAccount.email;
            existingAccount.linkedAt = new Date();
        } else {
            user.socialAccounts.push({
                provider,
                providerId,
                email: normalizedEmail
            });
        }
    }

    await user.save();
    return user;
}

async function exchangeGoogleCodeForProfile({ code, redirectUri }) {
    const config = getOAuthConfig('google');
    if (!config?.clientId || !config?.clientSecret) {
        throw new Error('Google OAuth is not configured.');
    }

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            code,
            client_id: config.clientId,
            client_secret: config.clientSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code'
        })
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) {
        throw new Error(tokenData.error_description || tokenData.error || 'Failed to exchange Google code.');
    }

    const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const profile = await profileResponse.json();
    if (!profileResponse.ok || !profile.sub) {
        throw new Error('Failed to fetch Google profile.');
    }

    return {
        providerId: profile.sub,
        email: profile.email,
        name: profile.name,
        avatar: profile.picture
    };
}

async function exchangeFacebookCodeForProfile({ code, redirectUri }) {
    const config = getOAuthConfig('facebook');
    if (!config?.clientId || !config?.clientSecret) {
        throw new Error('Facebook OAuth is not configured.');
    }

    const tokenUrl = new URL('https://graph.facebook.com/v20.0/oauth/access_token');
    tokenUrl.search = new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUri,
        code
    }).toString();

    const tokenResponse = await fetch(tokenUrl);
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) {
        throw new Error(tokenData.error?.message || 'Failed to exchange Facebook code.');
    }

    const profileUrl = new URL('https://graph.facebook.com/me');
    profileUrl.search = new URLSearchParams({
        fields: 'id,name,email,picture.type(large)',
        access_token: tokenData.access_token
    }).toString();

    const profileResponse = await fetch(profileUrl);
    const profile = await profileResponse.json();
    if (!profileResponse.ok || !profile.id) {
        throw new Error(profile.error?.message || 'Failed to fetch Facebook profile.');
    }

    return {
        providerId: profile.id,
        email: profile.email,
        name: profile.name,
        avatar: profile.picture?.data?.url || ''
    };
}

async function creditWalletForTopup(payment) {
    if (!payment || payment.type !== 'wallet_topup') return;
    if (payment.status === 'completed' && payment.metadata?.walletCredited) return;

    const user = await User.findById(payment.user);
    if (!user) return;

    user.walletBalance += payment.amountDZD;
    user.transactions.push({
        amount: payment.amountDZD,
        type: 'credit',
        description: `Wallet Top-Up (${payment.method})`,
        date: new Date()
    });
    await user.save();

    payment.status = 'completed';
    payment.metadata = { ...(payment.metadata || {}), walletCredited: true };
    await payment.save();

    emitRealtimeRefresh([payment.user], 'wallet-topup');
}

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'landingpage.html'));
});

// Explicit routes for other pages (optional but good for clean URLs if needed later)
app.get('/signup', (req, res) => {
    res.sendFile(path.join(__dirname, 'signup.html'));
});

app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'login.html'));
});

app.get('/api/landing/stats', async (req, res) => {
    try {
        const stats = await buildLandingStats();
        res.status(200).json(stats);
    } catch (error) {
        console.error('Landing stats error:', error);
        res.status(500).json({ error: 'Failed to load landing stats.' });
    }
});

app.get('/api/send-verification', (req, res) => {
    res.send('This endpoint only accepts POST requests from the Abroadly signup page.');
});

// Support Form Submission
app.post('/api/support', async (req, res) => {
    const { name, email, subject, message } = req.body;
    if (!name || !email || !subject || !message) {
        return res.status(400).json({ error: 'All fields are required.' });
    }
    try {
        const mailOptions = {
            from: `"Abroadly Support" <${process.env.EMAIL_USER}>`,
            replyTo: email,
            to: process.env.EMAIL_USER,
            subject: `[Support Request] ${subject}`,
            text: `Name: ${name}\nEmail: ${email}\n\nMessage:\n${message}`
        };
        await transporter.sendMail(mailOptions);
        res.status(200).json({ message: 'Message sent successfully!' });
    } catch (error) {
        console.error('Support email error:', error);
        res.status(500).json({ error: 'Failed to send message.' });
    }
});

// Full Signup Flow
app.post('/api/signup', upload.array('documents', 5), async (req, res) => {
    const {
        email,
        name,
        password,
        role,
        institution,
        yearsAbroad,
        bio,
        avatar,
        country,
        spokenLanguage
    } = req.body;
    const documents = req.files;

    if (!email || !password || !name) {
        return res.status(400).json({ error: 'Name, email, and password are required' });
    }

    try {
        const normalizedEmail = String(email).trim().toLowerCase();
        const normalizedRole = role === 'mentor' ? 'mentor' : 'student';
        const normalizedCountry = String(country || '').trim();
        const normalizedSpokenLanguage = String(spokenLanguage || '').trim();

        // 1. Check if user already exists
        const existingUser = await User.findOne({ email: normalizedEmail });
        if (existingUser) {
            return res.status(400).json({ error: 'Email is already registered' });
        }

        // 2. Hash Password
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        // Generate default avatar if not provided
        let userAvatar = req.body.avatar || '';
        if (!userAvatar) {
            const firstLetter = name.trim().charAt(0).toUpperCase() || 'U';
            userAvatar = `https://ui-avatars.com/api/?name=${firstLetter}&background=random&color=fff&size=150`;
        }

        // 3. Save User Unverified
        const userObj = {
            name,
            email: normalizedEmail,
            password: hashedPassword,
            role: normalizedRole,
            avatar: userAvatar,
            isVerified: false,
            applicationStatus: normalizedRole === 'mentor' ? 'Pending' : 'Approved',
            adminRemarks: '',
            country: normalizedCountry,
            spokenLanguage: normalizedSpokenLanguage,
            languages: uniqueStrings([normalizedSpokenLanguage]),
            signInProviders: ['email']
        };

        if (normalizedRole === 'mentor') {
            userObj.institution = institution || '';
            userObj.yearsAbroad = yearsAbroad ? parseInt(yearsAbroad) : 1;
            userObj.bio = bio || '';
            userObj.hourlyRate = 0;
        }

        const newUser = new User(userObj);
        await newUser.save();

        // 4. Generate Verification Token
        const token = jwt.sign(
            { userId: newUser._id },
            process.env.SESSION_SECRET || 'abroadly_secure_secret',
            { expiresIn: '1d' }
        );

        const verificationLink = `http://localhost:${process.env.PORT || 3000}/api/verify?token=${token}`;

        // 5. Send Email
        const mailOptions = {
            from: `"Abroadly Team" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: 'Verify your Abroadly account',
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                    <div style="background-color: #0B0F19; padding: 20px; text-align: center;">
                        <h2 style="color: #F5C97A; margin: 0;">Abroadly</h2>
                    </div>
                    <div style="padding: 30px; background-color: #ffffff; color: #374151;">
                        <h3 style="color: #111827; font-size: 20px;">Welcome to Abroadly, ${name}!</h3>
                        <p style="font-size: 16px; line-height: 1.5;">
                            ${normalizedRole === 'mentor'
                    ? 'We are excited to have you join as a mentor! Our team is reviewing your uploaded documents. Meanwhile, please verify your email address to secure your account.'
                    : 'You are one step closer to your international education journey! Please verify your email address to activate your account.'}
                        </p>
                        <div style="text-align: center; margin: 30px 0;">
                            <a href="${verificationLink}" style="background-color: #F5C97A; color: #0B0F19; padding: 12px 24px; text-decoration: none; border-radius: 9999px; font-weight: bold; font-size: 16px; display: inline-block;">
                                Verify Email Address
                            </a>
                        </div>
                        <p style="font-size: 14px; color: #6b7280; text-align: center; margin-top: 30px;">
                            If you did not request this email, you can safely ignore it.
                        </p>
                    </div>
                    <div style="background-color: #f3f4f6; padding: 15px; text-align: center; font-size: 12px; color: #9ca3af;">
                        &copy; ${new Date().getFullYear()} Abroadly. All rights reserved.
                    </div>
                </div>
            `
        };

        // Admin Email Attachments Array
        const adminAttachments = documents ? documents.map(file => ({
            filename: file.originalname,
            content: file.buffer,
            contentType: file.mimetype
        })) : [];

        const adminMailOptions = {
            from: `"Abroadly System" <${process.env.EMAIL_USER}>`,
            to: process.env.EMAIL_USER, // Admin email
            subject: `[NEW APPLICATION] ${normalizedRole.toUpperCase()} Application - ${name}`,
            html: `
                <h3>New ${normalizedRole} Application</h3>
                <p><strong>Name:</strong> ${name}</p>
                <p><strong>Email:</strong> ${normalizedEmail}</p>
                ${normalizedRole === 'mentor' ? `
                    <p><strong>Institution:</strong> ${institution}</p>
                    <p><strong>Years Abroad:</strong> ${yearsAbroad}</p>
                    <p><strong>Bio:</strong> ${bio}</p>
                ` : ''}
                <p>Please review the attached documents. You can approve or reject this user from your Admin Dashboard.</p>
            `,
            attachments: adminAttachments
        };

        await transporter.sendMail(mailOptions); // to user
        if (normalizedRole === 'mentor') {
            await transporter.sendMail(adminMailOptions); // to admin
        }
        
        console.log(`Verification email sent to ${normalizedEmail}.`);
        res.status(201).json({ message: 'User created. Verification email sent successfully' });

    } catch (error) {
        console.error('Error during signup:', error);
        res.status(500).json({ error: 'Server error during signup' });
    }
});

// Verification Endpoint
app.get('/api/verify', async (req, res) => {
    const { token } = req.query;

    if (!token) {
        return res.status(400).send('Invalid or missing verification token.');
    }

    try {
        const decoded = jwt.verify(token, process.env.SESSION_SECRET || 'abroadly_secure_secret');
        const user = await User.findById(decoded.userId);

        if (!user) {
            return res.status(400).send('invalid verification link.');
        }

        user.isVerified = true;
        await user.save();

        // Redirect to login page upon success
        res.redirect('/login.html?verified=true');
    } catch (error) {
        console.error('Verification error:', error);
        res.status(400).send('Verification link expired or invalid.');
    }
});

// Resend Verification Email
app.post('/api/resend-verification', async (req, res) => {
    const { email } = req.body;

    try {
        const user = await User.findOne({ email });
        if (!user) return res.status(404).json({ error: 'User not found' });
        if (user.isVerified) return res.status(400).json({ error: 'User is already verified' });

        const token = jwt.sign(
            { userId: user._id },
            process.env.SESSION_SECRET || 'abroadly_secure_secret',
            { expiresIn: '1d' }
        );
        const verificationLink = `http://localhost:${process.env.PORT || 3000}/api/verify?token=${token}`;

        const mailOptions = {
            from: `"Abroadly Team" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: 'Verify your Abroadly account',
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                    <div style="background-color: #0B0F19; padding: 20px; text-align: center;">
                        <h2 style="color: #F5C97A; margin: 0;">Abroadly</h2>
                    </div>
                    <div style="padding: 30px; background-color: #ffffff; color: #374151;">
                        <h3 style="color: #111827; font-size: 20px;">Welcome to Abroadly, ${user.name}!</h3>
                        <p style="font-size: 16px; line-height: 1.5;">
                            Please verify your email address to secure your account.
                        </p>
                        <div style="text-align: center; margin: 30px 0;">
                            <a href="${verificationLink}" style="background-color: #F5C97A; color: #0B0F19; padding: 12px 24px; text-decoration: none; border-radius: 9999px; font-weight: bold; font-size: 16px; display: inline-block;">
                                Verify Email Address
                            </a>
                        </div>
                    </div>
                </div>
            `
        };
        await transporter.sendMail(mailOptions);
        res.status(200).json({ message: 'Verification email resent' });
    } catch (error) {
        console.error('Error resending email:', error);
        res.status(500).json({ error: 'Failed to resend email' });
    }
});

app.get('/api/auth/:provider/start', (req, res) => {
    try {
        const provider = req.params.provider;
        if (!['google', 'facebook'].includes(provider)) {
            return res.status(404).json({ error: 'Unknown provider.' });
        }

        const config = getOAuthConfig(provider);
        if (!config?.clientId || !config?.clientSecret) {
            return res.status(503).json({ error: `${provider} OAuth is not configured on the server.` });
        }

        const mode = req.query.mode === 'signup' ? 'signup' : 'login';
        const role = req.query.role === 'mentor' ? 'mentor' : 'student';
        if (mode === 'signup' && role === 'mentor') {
            return res.redirect('/signup.html?oauth_error=mentor_requires_documents');
        }

        const state = buildOAuthState({
            provider,
            mode,
            role,
            returnTo: req.query.returnTo || ''
        });
        const redirectUri = `${getBaseUrl(req)}/api/auth/${provider}/callback`;

        if (provider === 'google') {
            const googleUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
            googleUrl.search = new URLSearchParams({
                client_id: config.clientId,
                redirect_uri: redirectUri,
                response_type: 'code',
                scope: 'openid email profile',
                access_type: 'offline',
                prompt: mode === 'signup' ? 'consent' : 'select_account',
                state
            }).toString();
            return res.redirect(googleUrl.toString());
        }

        const facebookUrl = new URL('https://www.facebook.com/v20.0/dialog/oauth');
        facebookUrl.search = new URLSearchParams({
            client_id: config.clientId,
            redirect_uri: redirectUri,
            response_type: 'code',
            scope: 'email,public_profile',
            state
        }).toString();
        return res.redirect(facebookUrl.toString());
    } catch (error) {
        console.error('OAuth start error:', error);
        res.redirect('/login.html?oauth_error=start_failed');
    }
});

app.get('/api/auth/google/callback', async (req, res) => {
    const redirectUri = `${getBaseUrl(req)}/api/auth/google/callback`;

    try {
        const state = readOAuthState(req.query.state);
        const profile = await exchangeGoogleCodeForProfile({
            code: req.query.code,
            redirectUri
        });
        const user = await upsertOAuthUser({ provider: 'google', ...profile });
        if (user.role === 'mentor' && user.applicationStatus !== 'Approved') {
            return res.redirect('/login.html?oauth_error=mentor_review_pending');
        }

        const token = issueAuthToken(user);
        const next = state.returnTo || getDashboardPath(user.role);
        return res.redirect(`/auth-callback.html?token=${encodeURIComponent(token)}&next=${encodeURIComponent(next)}`);
    } catch (error) {
        console.error('Google OAuth callback error:', error);
        res.redirect('/login.html?oauth_error=google_failed');
    }
});

app.get('/api/auth/facebook/callback', async (req, res) => {
    const redirectUri = `${getBaseUrl(req)}/api/auth/facebook/callback`;

    try {
        const state = readOAuthState(req.query.state);
        const profile = await exchangeFacebookCodeForProfile({
            code: req.query.code,
            redirectUri
        });
        const user = await upsertOAuthUser({ provider: 'facebook', ...profile });
        if (user.role === 'mentor' && user.applicationStatus !== 'Approved') {
            return res.redirect('/login.html?oauth_error=mentor_review_pending');
        }

        const token = issueAuthToken(user);
        const next = state.returnTo || getDashboardPath(user.role);
        return res.redirect(`/auth-callback.html?token=${encodeURIComponent(token)}&next=${encodeURIComponent(next)}`);
    } catch (error) {
        console.error('Facebook OAuth callback error:', error);
        res.redirect('/login.html?oauth_error=facebook_failed');
    }
});

// Login Endpoint
app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
    }

    try {
        const user = await User.findOne({ email: String(email).trim().toLowerCase() });

        // Error 1: Email not found
        if (!user) {
            return res.status(404).json({ error: 'Email not found in our records.' });
        }

        // Error 2: Incorrect Password
        if (!user.password) {
            return res.status(400).json({
                error: `This account uses ${uniqueStrings(user.signInProviders || []).join(' / ')} sign-in. Continue with your provider or set a password first.`
            });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(401).json({ error: 'Incorrect password. Try again.' });
        }

        // Error 3: Not Verified Email
        if (!user.isVerified) {
            return res.status(403).json({ error: 'Please verify your email before logging in.' });
        }

        // Error 4: Admin Approval Status Check
        if (user.applicationStatus === 'Pending') {
            return res.status(403).json({ error: 'Your documents are still being reviewed by our admin team. Please wait for an email update.' });
        }
        if (user.applicationStatus === 'Rejected') {
            return res.status(403).json({ error: `Your application was rejected. Reason: ${user.adminRemarks || 'Contact support'}` });
        }

        // Success
        const token = issueAuthToken(user);

        res.status(200).json({
            message: 'Login successful',
            token,
            user: serializeUser(user)
        });

    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ error: 'Server error during login' });
    }
});

// Forgot Password
app.post('/api/forgot-password', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required' });

    try {
        const user = await User.findOne({ email });
        if (!user) {
            return res.status(404).json({ error: 'User with this email does not exist.' });
        }

        // Create a stateless unique token using a secret + user's current password hash. 
        // This makes the token invalid immediately once the password is changed.
        const secret = (process.env.SESSION_SECRET || 'abroadly_secure_secret') + user.password;
        const token = jwt.sign({ email: user.email, id: user._id }, secret, { expiresIn: '15m' });

        const resetLink = `http://localhost:${process.env.PORT || 3000}/reset-password.html?id=${user._id}&token=${token}`;

        const mailOptions = {
            from: `"Abroadly Security" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: 'Password Reset Request - Abroadly',
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                    <div style="background-color: #0B0F19; padding: 20px; text-align: center;">
                        <h2 style="color: #F5C97A; margin: 0;">Abroadly</h2>
                    </div>
                    <div style="padding: 30px; background-color: #ffffff; color: #374151;">
                        <h3 style="color: #111827; font-size: 20px;">Reset Your Password</h3>
                        <p style="font-size: 16px; line-height: 1.5;">
                            We received a request to reset your password. Click the button below to choose a new one. This link expires in 15 minutes.
                        </p>
                        <div style="text-align: center; margin: 30px 0;">
                            <a href="${resetLink}" style="background-color: #F5C97A; color: #0B0F19; padding: 12px 24px; text-decoration: none; border-radius: 9999px; font-weight: bold; font-size: 16px; display: inline-block;">
                                Reset Password
                            </a>
                        </div>
                        <p style="font-size: 14px; color: #6b7280; text-align: center; margin-top: 30px;">
                            If you did not request a password reset, you can safely ignore this email.
                        </p>
                    </div>
                </div>
            `
        };

        await transporter.sendMail(mailOptions);
        res.status(200).json({ message: 'Password reset link sent to your email.' });
    } catch (error) {
        console.error('Forgot password error:', error);
        res.status(500).json({ error: 'Failed to process request.' });
    }
});

// Reset Password
app.post('/api/reset-password', async (req, res) => {
    const { id, token, password } = req.body;

    if (!id || !token || !password) {
        return res.status(400).json({ error: 'All fields are required.' });
    }

    try {
        const user = await User.findById(id);
        if (!user) return res.status(400).json({ error: 'Invalid user.' });

        const secret = (process.env.SESSION_SECRET || 'abroadly_secure_secret') + user.password;

        try {
            jwt.verify(token, secret);
        } catch (err) {
            return res.status(400).json({ error: 'Reset link has expired or is invalid.' });
        }

        // Hash new password
        const salt = await bcrypt.genSalt(10);
        user.password = await bcrypt.hash(password, salt);
        await user.save();

        res.status(200).json({ message: 'Password has been reset successfully.' });
    } catch (error) {
        console.error('Reset password error:', error);
        res.status(500).json({ error: 'Failed to reset password.' });
    }
});

// Middleware to authenticate JWT
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ error: 'Access denied. No token provided.' });

    try {
        const decoded = jwt.verify(token, process.env.SESSION_SECRET || 'abroadly_secure_secret');
        req.user = decoded;
        next();
    } catch (err) {
        res.status(403).json({ error: 'Invalid or expired token.' });
    }
};

// Update Avatar Endpoint
app.post('/api/user/avatar', authenticateToken, async (req, res) => {
    const { avatar } = req.body;

    if (!avatar) {
        return res.status(400).json({ error: 'Avatar data is required.' });
    }

    try {
        const user = await User.findById(req.user.userId);
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        user.avatar = avatar;
        await user.save();

        res.status(200).json({ message: 'Avatar updated successfully', avatar: user.avatar });
    } catch (error) {
        console.error('Error updating avatar:', error);
        res.status(500).json({ error: 'Failed to update avatar.' });
    }
});

// ============================
// GENERAL USER & WALLET ENDPOINTS
// ============================

// GET full user profile (including wallet balance and transactions)
app.get('/api/user/me', authenticateToken, async (req, res) => {
    try {
        let user = await User.findById(req.user.userId).select('-password');
        if (!user) return res.status(404).json({ error: 'User not found.' });
        if (user.role === 'mentor') {
            user = await syncMentorDerivedStats(user._id);
        }
        res.status(200).json(serializeUser(user));
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch user data.' });
    }
});

// Alias: GET /api/user/profile (same as /api/user/me)
app.get('/api/user/profile', authenticateToken, async (req, res) => {
    try {
        let user = await User.findById(req.user.userId).select('-password');
        if (!user) return res.status(404).json({ error: 'User not found.' });
        if (user.role === 'mentor') {
            user = await syncMentorDerivedStats(user._id);
        }
        res.status(200).json(serializeUser(user));
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch user data.' });
    }
});

app.put('/api/user/profile', authenticateToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.userId);
        if (!user) return res.status(404).json({ error: 'User not found.' });

        const allowedBaseFields = ['name', 'country', 'spokenLanguage'];
        allowedBaseFields.forEach((field) => {
            if (req.body[field] !== undefined) {
                user[field] = typeof req.body[field] === 'string' ? req.body[field].trim() : req.body[field];
            }
        });

        if (user.role === 'mentor') {
            const mentorFields = ['specialty', 'bio', 'institution', 'responseTime'];
            mentorFields.forEach((field) => {
                if (req.body[field] !== undefined) {
                    user[field] = typeof req.body[field] === 'string' ? req.body[field].trim() : req.body[field];
                }
            });

            if (req.body.languages !== undefined) {
                user.languages = uniqueStrings(Array.isArray(req.body.languages) ? req.body.languages : [req.body.languages]);
            } else if (user.spokenLanguage) {
                user.languages = uniqueStrings([user.spokenLanguage, ...(user.languages || [])]);
            }
        } else if (user.spokenLanguage) {
            user.languages = uniqueStrings([user.spokenLanguage]);
        }

        if (req.body.paymentProfile && typeof req.body.paymentProfile === 'object') {
            user.paymentProfile = {
                ...(user.paymentProfile || {}),
                ...req.body.paymentProfile
            };
        }

        await user.save();
        res.status(200).json({ message: 'Profile updated successfully.', user: serializeUser(user) });
    } catch (error) {
        console.error('User profile update error:', error);
        res.status(500).json({ error: 'Failed to update profile.' });
    }
});


// POST Add Funds to Wallet (manual/local methods only)
app.post('/api/user/wallet/add', authenticateToken, async (req, res) => {
    try {
        const { amount, method, provider, providerTransactionId, payerPhone, payerAccount } = req.body;
        if (!amount || isNaN(amount) || amount <= 0) {
            return res.status(400).json({ error: 'Valid amount is required.' });
        }
        const normalizedMethod = method || 'card';
        if (normalizedMethod === 'card') {
            return res.status(400).json({ error: 'Card top-up must use Stripe checkout endpoint.' });
        }
        if (!providerTransactionId || String(providerTransactionId).trim().length < 4) {
            return res.status(400).json({ error: 'Provider transaction ID is required.' });
        }

        const user = await User.findById(req.user.userId);
        if (!user) return res.status(404).json({ error: 'User not found.' });

        const amountDZD = Number(amount);
        const payment = await Payment.create({
            user: user._id,
            type: 'wallet_topup',
            amountDZD,
            method: normalizedMethod,
            provider: provider || 'manual',
            providerTransactionId: String(providerTransactionId).trim(),
            status: 'initiated',
            reference: generatePaymentReference('TOPUP'),
            metadata: {
                source: 'wallet_add_endpoint',
                payerPhone: String(payerPhone || '').trim(),
                payerAccount: String(payerAccount || '').trim(),
                verificationMode: 'transaction_reference'
            }
        });

        await creditWalletForTopup(payment);
        const refreshedUser = await User.findById(req.user.userId).select('-password');
        emitRealtimeRefresh([req.user.userId], 'wallet-topup');

        res.status(200).json({
            message: `Successfully added ${amountDZD} DZD to your wallet.`,
            walletBalance: refreshedUser?.walletBalance || 0,
            transactions: refreshedUser?.transactions || [],
            payment
        });
    } catch (error) {
        res.status(500).json({ error: 'Failed to top up wallet.' });
    }
});

// POST Create Stripe Checkout Session for card top-up
app.post('/api/payments/stripe/create-checkout-session', authenticateToken, async (req, res) => {
    try {
        if (!stripe) {
            return res.status(503).json({ error: 'Stripe is not configured on the server.' });
        }
        const { amount } = req.body;
        if (!amount || isNaN(amount) || Number(amount) <= 0) {
            return res.status(400).json({ error: 'Valid amount is required.' });
        }
        const amountDZD = Math.round(Number(amount));
        const user = await User.findById(req.user.userId).select('name email');
        if (!user) return res.status(404).json({ error: 'User not found.' });

        const payment = await Payment.create({
            user: user._id,
            type: 'wallet_topup',
            amountDZD,
            method: 'card',
            provider: 'stripe',
            providerTransactionId: 'pending',
            status: 'initiated',
            reference: generatePaymentReference('TOPUP'),
            metadata: { source: 'stripe_checkout' }
        });

        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const session = await stripe.checkout.sessions.create({
            mode: 'payment',
            payment_method_types: ['card'],
            customer_email: user.email || undefined,
            metadata: {
                paymentId: String(payment._id),
                userId: String(user._id)
            },
            line_items: [
                {
                    quantity: 1,
                    price_data: {
                        currency: 'dzd',
                        product_data: { name: 'Abroadly Wallet Top-Up' },
                        unit_amount: amountDZD * 100
                    }
                }
            ],
            success_url: `${baseUrl}/user-dashboard.html?payment_success=1&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${baseUrl}/user-dashboard.html?payment_cancelled=1`
        });

        payment.providerTransactionId = session.payment_intent ? String(session.payment_intent) : 'pending';
        payment.metadata = { ...(payment.metadata || {}), stripeCheckoutSessionId: session.id };
        await payment.save();

        res.status(200).json({ checkoutUrl: session.url, paymentId: payment._id });
    } catch (error) {
        console.error('Stripe checkout session error:', error);
        res.status(500).json({ error: 'Failed to create Stripe checkout session.' });
    }
});

// POST Book a Mentor (Escrow hold until service completion)
app.post('/api/user/book', authenticateToken, async (req, res) => {
    try {
        const { mentorId, title, goalType, meetingMode, durationMinutes, notes } = req.body;
        if (!mentorId) return res.status(400).json({ error: 'Missing booking details.' });

        const user = await User.findById(req.user.userId);
        const mentor = await User.findById(mentorId);

        if (!user) return res.status(404).json({ error: 'User not found.' });
        if (!mentor || mentor.role !== 'mentor') return res.status(404).json({ error: 'Mentor not found.' });

        const mentorPricing = getBookableSessionPrice(mentor);
        const costDZD = mentorPricing.amountDZD;
        if (costDZD <= 0) {
            return res.status(400).json({ error: 'This mentor has not set a session price yet.' });
        }

        if (user.walletBalance < costDZD) {
            return res.status(400).json({ error: 'Insufficient funds. Please top up your wallet.' });
        }

        // Deduct from User
        user.walletBalance -= costDZD;
        user.transactions.push({
            amount: costDZD,
            type: 'debit',
            description: `Session Booking: ${title || 'Mentorship Call'} with ${mentor.name}`,
            date: new Date()
        });

        const scheduledAt = parseScheduledAt(req.body);

        const payment = await Payment.create({
            user: user._id,
            mentor: mentor._id,
            type: 'booking_escrow',
            amountDZD: costDZD,
            commissionRate: PLATFORM_COMMISSION_RATE,
            method: 'wallet',
            provider: 'wallet',
            providerTransactionId: generatePaymentReference('WALLET'),
            status: 'escrow_hold',
            reference: generatePaymentReference('ESCROW'),
            metadata: {
                title: title || `Session with ${mentor.name}`,
                goalType: goalType || 'General Guidance',
                amountUSD: mentorPricing.amountUSD || 0,
                durationMinutes: mentorPricing.durationMinutes || Number(durationMinutes) || 45
            }
        });

        const booking = await Booking.create({
            student: user._id,
            mentor: mentor._id,
            title: title || `Session with ${mentor.name}`,
            goalType: goalType || 'General Guidance',
            meetingMode: meetingMode === 'audio' ? 'audio' : 'video',
            scheduledAt,
            durationMinutes: Number(durationMinutes) > 0 ? Number(durationMinutes) : 45,
            amountDZD: costDZD,
            payment: payment._id,
            paymentStatus: 'escrow_hold',
            status: 'pending',
            notes: notes || ''
        });
        payment.booking = booking._id;
        await payment.save();

        await user.save();
        await syncBookingCalendarEvents(booking);
        await syncMentorDerivedStats(mentor._id);
        emitRealtimeRefresh([user._id, mentor._id], 'booking-created');

        res.status(200).json({ 
            message: 'Session booked successfully.',
            remainingBalance: user.walletBalance,
            booking,
            payment
        });
    } catch (error) {
        console.error('Booking Error:', error);
        res.status(500).json({ error: 'Failed to process booking.' });
    }
});

// GET: List bookings for current user (student or mentor)
app.get('/api/bookings/me', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId).select('role');
        if (!me) return res.status(404).json({ error: 'User not found.' });

        const query = me.role === 'mentor' ? { mentor: me._id } : { student: me._id };
        const bookings = await Booking.find(query)
            .populate('student', 'name avatar')
            .populate('mentor', 'name avatar')
            .sort({ createdAt: -1 });

        const now = new Date();
        const myRatings = await Rating.find({
            reviewer: req.user.userId,
            booking: { $in: bookings.map((item) => item._id) }
        }).select('booking');
        const ratedBookingIds = new Set(myRatings.map((item) => String(item.booking)));
        const grouped = { upcoming: [], pending: [], waitlist: [], history: [] };

        bookings.forEach((booking) => {
            const bookingPayload = {
                ...booking.toObject(),
                hasMyRating: ratedBookingIds.has(String(booking._id))
            };
            const when = booking.scheduledAt ? new Date(booking.scheduledAt) : null;
            const shouldBeHistory =
                booking.status === 'completed' ||
                booking.status === 'rejected' ||
                booking.status === 'cancelled' ||
                (booking.status === 'accepted' && when && when < now);

            if (shouldBeHistory) grouped.history.push(bookingPayload);
            else if (booking.status === 'waitlist') grouped.waitlist.push(bookingPayload);
            else if (booking.status === 'pending') grouped.pending.push(bookingPayload);
            else grouped.upcoming.push(bookingPayload);
        });

        res.status(200).json(grouped);
    } catch (error) {
        console.error('Bookings fetch error:', error);
        res.status(500).json({ error: 'Failed to load bookings.' });
    }
});

app.post('/api/ratings', authenticateToken, async (req, res) => {
    try {
        const { bookingId, rating, comment } = req.body;
        const numericRating = Math.round(Number(rating));
        if (!bookingId) return res.status(400).json({ error: 'bookingId is required.' });
        if (!Number.isFinite(numericRating) || numericRating < 1 || numericRating > 5) {
            return res.status(400).json({ error: 'Rating must be between 1 and 5.' });
        }

        const booking = await Booking.findById(bookingId);
        if (!booking) return res.status(404).json({ error: 'Booking not found.' });
        if (String(booking.student) !== String(req.user.userId)) {
            return res.status(403).json({ error: 'Only the booked student can rate this mentor.' });
        }
        if (booking.status !== 'completed') {
            return res.status(400).json({ error: 'You can only rate completed sessions.' });
        }

        const existing = await Rating.findOne({ booking: booking._id });
        if (existing) return res.status(409).json({ error: 'This booking is already rated.' });

        const created = await Rating.create({
            booking: booking._id,
            reviewer: booking.student,
            reviewee: booking.mentor,
            rating: numericRating,
            comment: String(comment || '').trim()
        });

        await syncMentorDerivedStats(booking.mentor);
        emitRealtimeRefresh([booking.student, booking.mentor], 'new-rating');

        res.status(201).json({ message: 'Rating submitted.', rating: created });
    } catch (error) {
        console.error('Create rating error:', error);
        res.status(500).json({ error: 'Failed to submit rating.' });
    }
});

// PUT: Update booking status (mentor-side actions)
app.put('/api/bookings/:id/status', authenticateToken, async (req, res) => {
    try {
        const { status } = req.body;
        const allowed = ['accepted', 'waitlist', 'completed', 'rejected', 'cancelled'];
        if (!allowed.includes(status)) return res.status(400).json({ error: 'Invalid status.' });

        const me = await User.findById(req.user.userId).select('role');
        if (!me) return res.status(404).json({ error: 'User not found.' });

        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ error: 'Booking not found.' });

        const isMentorAction = booking.mentor.toString() === req.user.userId;
        const isStudentAction = booking.student.toString() === req.user.userId;
        if (!isMentorAction && !isStudentAction) return res.status(403).json({ error: 'Forbidden.' });
        if (status === 'accepted' && !isMentorAction) return res.status(403).json({ error: 'Only mentor can accept.' });

        if (status === 'completed') {
            await releaseBookingEscrow(booking);
        }

        if (status === 'cancelled' || status === 'rejected') {
            await refundBookingEscrow(booking);
        }

        booking.status = status;
        await booking.save();
        await syncBookingCalendarEvents(booking);
        await syncMentorDerivedStats(booking.mentor);
        emitRealtimeRefresh([booking.student, booking.mentor], 'booking-status');
        res.status(200).json({ message: 'Booking status updated.', booking });
    } catch (error) {
        console.error('Booking status update error:', error);
        res.status(500).json({ error: 'Failed to update booking status.' });
    }
});

app.put('/api/bookings/:id/details', authenticateToken, async (req, res) => {
    try {
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ error: 'Booking not found.' });

        const allowedUser = [String(booking.student), String(booking.mentor)].includes(String(req.user.userId));
        if (!allowedUser) return res.status(403).json({ error: 'Forbidden.' });

        if (req.body.title !== undefined) booking.title = String(req.body.title || '').trim() || booking.title;
        if (req.body.durationMinutes !== undefined) {
            const durationMinutes = Number(req.body.durationMinutes);
            if (durationMinutes > 0) booking.durationMinutes = durationMinutes;
        }

        const nextScheduledAt = parseScheduledAt(req.body);
        if (nextScheduledAt) booking.scheduledAt = nextScheduledAt;

        await booking.save();
        await syncBookingCalendarEvents(booking);
        emitRealtimeRefresh([booking.student, booking.mentor], 'booking-updated');

        res.status(200).json({ message: 'Booking updated successfully.', booking });
    } catch (error) {
        console.error('Booking details update error:', error);
        res.status(500).json({ error: 'Failed to update booking details.' });
    }
});

// Admin - Get All Users (For testing/viewing only)
app.get('/api/users', async (req, res) => {
    try {
        const users = await User.find().select('-password').sort({ createdAt: -1 });
        res.status(200).json(users);
    } catch (error) {
        console.error('Error fetching users:', error);
        res.status(500).json({ error: 'Failed to fetch users.' });
    }
});

// Get Verified Mentors for public listing
app.get('/api/mentors', async (req, res) => {
    try {
        const { country, specialty, language, search } = req.query;
        const query = {
            role: 'mentor',
            isVerified: true,
            applicationStatus: 'Approved'
        };
        const filters = [];

        if (country) {
            filters.push({ country: new RegExp(`^${escapeRegex(country)}$`, 'i') });
        }
        if (specialty) {
            filters.push({ specialty: new RegExp(`^${escapeRegex(specialty)}$`, 'i') });
        }
        if (language) {
            const languageRegex = new RegExp(`^${escapeRegex(language)}$`, 'i');
            filters.push({
                $or: [
                    { spokenLanguage: languageRegex },
                    { languages: { $elemMatch: { $regex: languageRegex } } }
                ]
            });
        }
        if (search) {
            const searchRegex = new RegExp(escapeRegex(search), 'i');
            filters.push({
                $or: [
                    { name: searchRegex },
                    { country: searchRegex },
                    { specialty: searchRegex },
                    { spokenLanguage: searchRegex },
                    { institution: searchRegex },
                    { bio: searchRegex },
                    { languages: { $elemMatch: { $regex: searchRegex } } }
                ]
            });
        }

        const mentors = await User.find(filters.length ? { ...query, $and: filters } : query)
            .select('name avatar country spokenLanguage specialty languages freeIntroSession hourlyRate isDocumentVerified institution createdAt rating reviewsCount availability bio')
            .sort({ createdAt: -1 });
        res.status(200).json(mentors.map(serializeMentor));
    } catch (error) {
        console.error('Error fetching mentors:', error);
        res.status(500).json({ error: 'Failed to fetch mentors.' });
    }
});

// ============================
// MENTOR DASHBOARD ENDPOINTS
// ============================

// GET: Full mentor profile (own data)
app.get('/api/mentor/me', authenticateToken, async (req, res) => {
    try {
        let user = await User.findById(req.user.userId).select('-password');
        if (!user) return res.status(404).json({ error: 'User not found.' });
        if (user.role !== 'mentor') return res.status(403).json({ error: 'Access restricted to mentors.' });
        user = await syncMentorDerivedStats(user._id);
        res.status(200).json(serializeUser(user));
    } catch (error) {
        console.error('Mentor me error:', error);
        res.status(500).json({ error: 'Failed to load profile.' });
    }
});

// PUT: Update mentor profile fields
app.put('/api/mentor/profile', authenticateToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.userId);
        if (!user) return res.status(404).json({ error: 'User not found.' });
        if (user.role !== 'mentor') return res.status(403).json({ error: 'Access restricted to mentors.' });

        const allowed = [
            'name', 'avatar', 'country', 'spokenLanguage', 'institution', 'specialty', 'languages',
            'bio', 'yearsAbroad', 'expertise', 'hourlyRate', 'freeIntroSession',
            'pricingPackages', 'policies', 'portfolio', 'responseTime', 'paymentProfile'
        ];
        allowed.forEach(field => {
            if (req.body[field] !== undefined) user[field] = req.body[field];
        });
        user.languages = uniqueStrings([user.spokenLanguage, ...(user.languages || [])]);
        await user.save();

        console.log(`Mentor profile updated: ${user.email}`);
        res.status(200).json({ message: 'Profile updated successfully.', user: serializeUser(user) });
    } catch (error) {
        console.error('Mentor profile update error:', error);
        res.status(500).json({ error: 'Failed to update profile.' });
    }
});

// PUT: Update availability schedule
app.put('/api/mentor/availability', authenticateToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.userId);
        if (!user) return res.status(404).json({ error: 'User not found.' });
        if (user.role !== 'mentor') return res.status(403).json({ error: 'Access restricted to mentors.' });

        if (req.body.timezone) user.availability.timezone = req.body.timezone;
        if (req.body.slots) user.availability.slots = req.body.slots;
        user.markModified('availability');
        await user.save();
        res.status(200).json({ message: 'Availability updated.', availability: user.availability });
    } catch (error) {
        console.error('Availability update error:', error);
        res.status(500).json({ error: 'Failed to update availability.' });
    }
});

// PUT: Toggle online/offline status
app.put('/api/mentor/toggle-online', authenticateToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.userId);
        if (!user) return res.status(404).json({ error: 'User not found.' });
        user.isOnline = !user.isOnline;
        await user.save();
        res.status(200).json({ message: `Status set to ${user.isOnline ? 'Online' : 'Offline'}`, isOnline: user.isOnline });
    } catch (error) {
        res.status(500).json({ error: 'Failed to toggle status.' });
    }
});

// PUT: Mentor updates their hourly rate directly
app.put('/api/mentor/update-price', authenticateToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.userId);
        if (!user || user.role !== 'mentor') return res.status(403).json({ error: 'Mentors only.' });

        const durationMinutes = clampNumber(
            req.body.durationMinutes ?? user.sessionPricing?.durationMinutes ?? 60,
            15,
            240,
            user.sessionPricing?.durationMinutes || 60
        );

        let amountUSD = Number(req.body.amountUSD);
        let amountDZD = Number(req.body.hourlyRate);
        let exchangeRateInfo = null;

        if (Number.isFinite(amountUSD) && amountUSD > 0) {
            try {
                exchangeRateInfo = await getUsdDzdExchangeRate({ forceRefresh: true });
            } catch (exchangeRateError) {
                if (Number(user.sessionPricing?.exchangeRate || 0) > 0) {
                    exchangeRateInfo = {
                        rate: Number(user.sessionPricing.exchangeRate),
                        source: user.sessionPricing.exchangeRateSource || 'cached_user_rate',
                        fetchedAt: user.sessionPricing.exchangeRateFetchedAt || new Date()
                    };
                } else {
                    return res.status(503).json({
                        error: 'Live USD to DZD rate is unavailable. Configure EXCHANGE_RATE_API_URL or USD_DZD_RATE_OVERRIDE to enable USD pricing.'
                    });
                }
            }
            amountDZD = Math.round(amountUSD * exchangeRateInfo.rate);
        } else if (Number.isFinite(amountDZD) && amountDZD > 0) {
            try {
                exchangeRateInfo = await getUsdDzdExchangeRate();
                amountUSD = Number((amountDZD / exchangeRateInfo.rate).toFixed(2));
            } catch (exchangeRateError) {
                amountUSD = Number(user.sessionPricing?.amountUSD || 0);
            }
        } else {
            return res.status(400).json({ error: 'Valid price is required.' });
        }

        user.hourlyRate = amountDZD;
        user.sessionPricing = {
            amountUSD: Number(amountUSD || 0),
            amountDZD,
            durationMinutes,
            exchangeRate: Number(exchangeRateInfo?.rate || user.sessionPricing?.exchangeRate || 0),
            exchangeRateSource: exchangeRateInfo?.source || user.sessionPricing?.exchangeRateSource || '',
            exchangeRateFetchedAt: exchangeRateInfo?.fetchedAt || user.sessionPricing?.exchangeRateFetchedAt || null
        };
        user.pricingPackages = [{
            name: '1:1 Session',
            duration: durationMinutes,
            priceDZD: amountDZD,
            priceUSD: Number(amountUSD || 0),
            currency: 'USD',
            description: 'Primary mentor session pricing'
        }];
        await user.save();
        res.status(200).json({
            message: 'Session price updated successfully',
            hourlyRate: user.hourlyRate,
            sessionPricing: user.sessionPricing,
            user: serializeUser(user)
        });
    } catch (error) {
        console.error('Price update error:', error);
        res.status(500).json({ error: error.message || 'Failed to update price.' });
    }
});

// POST: Direct Pay for Call
app.post('/api/user/pay-call', authenticateToken, async (req, res) => {
    try {
        const { mentorId } = req.body;
        if (!mentorId) return res.status(400).json({ error: 'Mentor ID required.' });

        const user = await User.findById(req.user.userId);
        const mentor = await User.findById(mentorId);

        if (!user) return res.status(404).json({ error: 'User not found.' });
        if (!mentor || mentor.role !== 'mentor') return res.status(404).json({ error: 'Mentor not found.' });

        const mentorPricing = getBookableSessionPrice(mentor);
        const costDZD = mentorPricing.amountDZD;
        if (costDZD <= 0) {
            return res.status(400).json({ error: 'This mentor has not set a session price yet.' });
        }

        if (user.walletBalance < costDZD) {
            return res.status(400).json({ error: 'Insufficient funds. Please top up your wallet.', costDZD });
        }

        // Deduct from User
        user.walletBalance -= costDZD;
        user.transactions.push({
            amount: costDZD,
            type: 'debit',
            description: `Paid Call Session with ${mentor.name}`,
            date: new Date()
        });

        const payment = await Payment.create({
            user: user._id,
            mentor: mentor._id,
            type: 'call_payment',
            amountDZD: costDZD,
            commissionRate: PLATFORM_COMMISSION_RATE,
            method: 'wallet',
            provider: 'wallet',
            providerTransactionId: generatePaymentReference('WALLET'),
            status: 'completed',
            reference: generatePaymentReference('CALL'),
            metadata: {
                amountUSD: mentorPricing.amountUSD || 0,
                durationMinutes: mentorPricing.durationMinutes || 60
            }
        });

        const commissionAmount = Math.round(costDZD * PLATFORM_COMMISSION_RATE);
        const mentorNetAmount = costDZD - commissionAmount;
        mentor.totalEarningsDZD += mentorNetAmount;
        mentor.transactions.push({
            amount: mentorNetAmount,
            type: 'credit',
            description: `Call payment released from ${user.name}`,
            date: new Date()
        });
        payment.commissionAmountDZD = commissionAmount;
        payment.mentorNetAmountDZD = mentorNetAmount;
        await payment.save();

        await user.save();
        await mentor.save();
        await syncMentorDerivedStats(mentor._id);
        emitRealtimeRefresh([user._id, mentor._id], 'call-payment');

        res.status(200).json({
            message: 'Payment successful. Call unlocked.',
            remainingBalance: user.walletBalance,
            payment
        });
    } catch (error) {
        console.error('Call payment error:', error);
        res.status(500).json({ error: 'Failed to process payment.' });
    }
});

// GET: Payment history for authenticated user
app.get('/api/payments/me', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId).select('role');
        if (!me) return res.status(404).json({ error: 'User not found.' });
        const query = me.role === 'mentor'
            ? { $or: [{ mentor: req.user.userId }, { user: req.user.userId }] }
            : { user: req.user.userId };
        const payments = await Payment.find(query)
            .populate('booking', 'title status scheduledAt')
            .sort({ createdAt: -1 });
        res.status(200).json(payments);
    } catch (error) {
        console.error('Payment history error:', error);
        res.status(500).json({ error: 'Failed to load payment history.' });
    }
});

app.get('/api/payments/me/export.csv', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId).select('role');
        if (!me) return res.status(404).json({ error: 'User not found.' });
        const query = me.role === 'mentor'
            ? { $or: [{ mentor: req.user.userId }, { user: req.user.userId }] }
            : { user: req.user.userId };
        const payments = await Payment.find(query)
            .populate('booking', 'title')
            .sort({ createdAt: -1 });

        const rows = [
            ['Date', 'Type', 'Status', 'AmountDZD', 'Method', 'Reference', 'BookingTitle'],
            ...payments.map((item) => [
                new Date(item.createdAt).toISOString(),
                item.type || '',
                item.status || '',
                Number(item.amountDZD || 0),
                item.method || '',
                item.reference || '',
                item.booking?.title || ''
            ])
        ];
        const csv = rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\n');

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="abroadly-payments.csv"');
        res.status(200).send(csv);
    } catch (error) {
        console.error('Payments CSV export error:', error);
        res.status(500).json({ error: 'Failed to export payments.' });
    }
});

app.get('/api/finance/summary', authenticateToken, async (req, res) => {
    try {
        const summary = await buildFinancialSummary(req.user.userId);
        if (!summary) return res.status(404).json({ error: 'User not found.' });

        let exchangeRate = null;
        try {
            exchangeRate = await getUsdDzdExchangeRate();
        } catch (exchangeRateError) {
            const storedRate = Number(summary.user?.sessionPricing?.exchangeRate || 0);
            exchangeRate = storedRate > 0
                ? {
                    rate: storedRate,
                    source: summary.user?.sessionPricing?.exchangeRateSource || 'cached_user_rate',
                    fetchedAt: summary.user?.sessionPricing?.exchangeRateFetchedAt || null
                }
                : null;
        }

        res.status(200).json({
            ...summary,
            exchangeRate,
            paymentCapabilities: {
                cardEnabled: Boolean(stripe),
                baridiMobReferenceRequired: true,
                ccpReferenceRequired: true
            }
        });
    } catch (error) {
        console.error('Finance summary error:', error);
        res.status(500).json({ error: 'Failed to load financial summary.' });
    }
});

app.get('/api/mentor/payout-requests', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId).select('role');
        if (!me || me.role !== 'mentor') {
            return res.status(403).json({ error: 'Mentors only.' });
        }
        const list = await PayoutRequest.find({ mentor: me._id }).sort({ createdAt: -1 });
        res.status(200).json({ payoutRequests: list });
    } catch (error) {
        console.error('Payout list error:', error);
        res.status(500).json({ error: 'Failed to load payout requests.' });
    }
});

app.post('/api/mentor/payout-requests', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId).select('role paymentProfile');
        if (!me || me.role !== 'mentor') {
            return res.status(403).json({ error: 'Mentors only.' });
        }
        await syncMentorDerivedStats(me._id);
        const summary = await buildFinancialSummary(me._id);
        if (!summary) return res.status(404).json({ error: 'User not found.' });

        const amountDZD = Math.round(Number(req.body.amountDZD));
        const method = String(req.body.method || me.paymentProfile?.payoutMethod || 'baridimob');
        const destination = String(req.body.destination || '').trim();
        const note = String(req.body.note || '').trim();
        const minAmount = 5000;

        if (!Number.isFinite(amountDZD) || amountDZD < minAmount) {
            return res.status(400).json({ error: `Minimum withdrawal amount is ${minAmount.toLocaleString('fr-DZ')} DZD.` });
        }
        if (!['baridimob', 'ccp', 'bank_transfer', 'paypal'].includes(method)) {
            return res.status(400).json({ error: 'Invalid payout method.' });
        }
        if (!destination) {
            return res.status(400).json({ error: 'Destination account/identifier is required.' });
        }
        if (amountDZD > Number(summary.metrics?.availableForWithdrawalDZD || 0)) {
            return res.status(400).json({ error: 'Requested amount exceeds available withdrawable balance.' });
        }

        const payoutRequest = await PayoutRequest.create({
            mentor: me._id,
            amountDZD,
            method,
            destination,
            note,
            status: 'pending'
        });

        emitRealtimeRefresh([me._id], 'payout-request-created');
        res.status(201).json({ message: 'Withdrawal request submitted.', payoutRequest });
    } catch (error) {
        console.error('Create payout request error:', error);
        res.status(500).json({ error: 'Failed to submit withdrawal request.' });
    }
});

// GET: Confirm Stripe session and credit wallet if paid
app.get('/api/payments/stripe/confirm-session/:sessionId', authenticateToken, async (req, res) => {
    try {
        if (!stripe) return res.status(503).json({ error: 'Stripe is not configured on the server.' });
        const session = await stripe.checkout.sessions.retrieve(req.params.sessionId);
        const payment = await Payment.findOne({ 'metadata.stripeCheckoutSessionId': session.id, user: req.user.userId });
        if (!payment) return res.status(404).json({ error: 'Payment record not found.' });

        if (session.payment_status === 'paid') {
            if (session.payment_intent) payment.providerTransactionId = String(session.payment_intent);
            await creditWalletForTopup(payment);
            const user = await User.findById(req.user.userId).select('walletBalance');
            return res.status(200).json({ status: 'paid', walletBalance: user?.walletBalance || 0, payment });
        }

        return res.status(200).json({ status: session.payment_status || 'pending' });
    } catch (error) {
        console.error('Stripe confirm session error:', error);
        res.status(500).json({ error: 'Failed to confirm session.' });
    }
});

// POST: Stripe webhook (payment lifecycle)
app.post('/api/payments/stripe/webhook', async (req, res) => {
    try {
        if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
            return res.status(503).json({ error: 'Stripe webhook is not configured.' });
        }
        const signature = req.headers['stripe-signature'];
        const event = stripe.webhooks.constructEvent(req.rawBody || JSON.stringify(req.body), signature, process.env.STRIPE_WEBHOOK_SECRET);

        if (event.type === 'checkout.session.completed') {
            const session = event.data.object;
            const paymentId = session.metadata?.paymentId;
            if (paymentId) {
                const payment = await Payment.findById(paymentId);
                if (payment) {
                    payment.providerTransactionId = session.payment_intent ? String(session.payment_intent) : payment.providerTransactionId;
                    payment.metadata = { ...(payment.metadata || {}), stripeCheckoutSessionId: session.id };
                    await creditWalletForTopup(payment);
                }
            }
        }

        if (event.type === 'payment_intent.payment_failed') {
            const paymentIntent = event.data.object;
            const payment = await Payment.findOne({ providerTransactionId: String(paymentIntent.id) });
            if (payment) {
                payment.status = 'failed';
                payment.metadata = {
                    ...(payment.metadata || {}),
                    failureReason: paymentIntent.last_payment_error?.message || 'Payment failed'
                };
                await payment.save();
            }
        }

        res.status(200).json({ received: true });
    } catch (error) {
        console.error('Stripe webhook error:', error.message);
        res.status(400).json({ error: 'Webhook signature verification failed.' });
    }
});

// ============================
// MESSAGING ENDPOINTS
// ============================

// GET: Fetch conversations (unique users texted)
app.get('/api/messages/conversations', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.userId;
        const messages = await Message.find({
            $or: [{ sender: userId }, { receiver: userId }]
        }).sort({ timestamp: -1 });

        const contactIds = new Set();
        messages.forEach(msg => {
            if (msg.sender.toString() !== userId) contactIds.add(msg.sender.toString());
            if (msg.receiver.toString() !== userId) contactIds.add(msg.receiver.toString());
        });

        const contacts = await User.find({ _id: { $in: Array.from(contactIds) } })
            .select('name avatar role isOnline');
        const latestByContact = new Map();
        const unreadByContact = new Map();

        messages.forEach((message) => {
            const otherUserId = String(message.sender) === String(userId)
                ? String(message.receiver)
                : String(message.sender);

            if (!latestByContact.has(otherUserId)) {
                latestByContact.set(otherUserId, message);
            }

            if (String(message.receiver) === String(userId) && !message.isRead) {
                unreadByContact.set(otherUserId, (unreadByContact.get(otherUserId) || 0) + 1);
            }
        });

        res.status(200).json(contacts.map((contact) => {
            const latestMessage = latestByContact.get(String(contact._id));
            return {
                _id: contact._id,
                name: contact.name,
                avatar: contact.avatar || buildAvatarUrl(contact.name),
                role: contact.role,
                isOnline: Boolean(contact.isOnline),
                unreadCount: unreadByContact.get(String(contact._id)) || 0,
                lastMessage: latestMessage?.content || '',
                lastMessageAt: latestMessage?.timestamp || null
            };
        }));
    } catch (error) {
        console.error('Fetch conversations error:', error);
        res.status(500).json({ error: 'Failed to load conversations.' });
    }
});

// GET: Fetch messages with a specific user
app.get('/api/messages/:otherUserId', authenticateToken, async (req, res) => {
    try {
        const userId = req.user.userId;
        const otherUserId = req.params.otherUserId;

        const messages = await Message.find({
            $or: [
                { sender: userId, receiver: otherUserId },
                { sender: otherUserId, receiver: userId }
            ]
        }).sort({ timestamp: 1 });

        await Message.updateMany(
            { sender: otherUserId, receiver: userId, isRead: false },
            { $set: { isRead: true } }
        );
        await markThreadNotificationsAsRead(userId, otherUserId);

        res.status(200).json(messages);
    } catch (error) {
        console.error('Fetch messages error:', error);
        res.status(500).json({ error: 'Failed to load messages.' });
    }
});

// POST: Send a message
app.post('/api/messages', authenticateToken, async (req, res) => {
    try {
        const { receiverId, content } = req.body;
        if (!receiverId || !content) return res.status(400).json({ error: 'Receiver and content are required.' });

        const sender = await User.findById(req.user.userId).select('name');
        if (!sender) return res.status(404).json({ error: 'Sender not found.' });

        const message = new Message({
            sender: req.user.userId,
            receiver: receiverId,
            content
        });

        await message.save();
        await createMessageNotification({ receiverId, sender, message });
        const senderSocketId = onlineUsers.get(req.user.userId);
        const receiverSocketId = onlineUsers.get(receiverId);
        const payload = {
            _id: message._id,
            sender: message.sender.toString(),
            receiver: message.receiver.toString(),
            content: message.content,
            isRead: message.isRead,
            timestamp: message.timestamp
        };

        if (senderSocketId) io.to(senderSocketId).emit('chat-message', payload);
        if (receiverSocketId) io.to(receiverSocketId).emit('chat-message', payload);
        res.status(201).json(message);
    } catch (error) {
        console.error('Send message error:', error);
        res.status(500).json({ error: 'Failed to send message.' });
    }
});

// GET: Unread message count (for message notifications badge)
app.get('/api/messages/unread-count', authenticateToken, async (req, res) => {
    try {
        const n = await Message.countDocuments({ receiver: req.user.userId, isRead: false });
        res.status(200).json({ unread: n });
    } catch (error) {
        res.status(500).json({ error: 'Failed to count unread messages.' });
    }
});

app.get('/api/notifications', authenticateToken, async (req, res) => {
    try {
        const notifications = await Notification.find({ user: req.user.userId })
            .sort({ createdAt: -1 })
            .limit(100);
        res.status(200).json({ notifications: notifications.map(serializeNotification) });
    } catch (error) {
        console.error('Notifications fetch error:', error);
        res.status(500).json({ error: 'Failed to load notifications.' });
    }
});

app.get('/api/notifications/unread-count', authenticateToken, async (req, res) => {
    try {
        const unread = await Notification.countDocuments({ user: req.user.userId, isRead: false });
        res.status(200).json({ unread });
    } catch (error) {
        res.status(500).json({ error: 'Failed to count notifications.' });
    }
});

app.put('/api/notifications/mark-all-read', authenticateToken, async (req, res) => {
    try {
        await Notification.updateMany(
            { user: req.user.userId, isRead: false },
            { $set: { isRead: true, readAt: new Date() } }
        );
        emitRealtimeRefresh([req.user.userId], 'notifications-mark-all');
        res.status(200).json({ message: 'Notifications marked as read.' });
    } catch (error) {
        res.status(500).json({ error: 'Failed to update notifications.' });
    }
});

app.put('/api/notifications/:id/read', authenticateToken, async (req, res) => {
    try {
        const notification = await Notification.findOneAndUpdate(
            { _id: req.params.id, user: req.user.userId },
            { $set: { isRead: true, readAt: new Date() } },
            { new: true }
        );
        if (!notification) return res.status(404).json({ error: 'Notification not found.' });
        emitRealtimeRefresh([req.user.userId], 'notification-read');
        res.status(200).json({ notification: serializeNotification(notification) });
    } catch (error) {
        res.status(500).json({ error: 'Failed to update notification.' });
    }
});

// GET: Calendar events from database (manual + synced session items)
app.get('/api/calendar/me', authenticateToken, async (req, res) => {
    try {
        const events = await CalendarEvent.find({
            owner: req.user.userId,
            status: { $ne: 'cancelled' }
        }).sort({ scheduledAt: 1 });

        res.status(200).json({ events });
    } catch (error) {
        console.error('Calendar error:', error);
        res.status(500).json({ error: 'Failed to load calendar.' });
    }
});

app.post('/api/calendar/events', authenticateToken, async (req, res) => {
    try {
        const { title, sessionType, durationMinutes, notes } = req.body;
        const scheduledAt = parseScheduledAt(req.body);

        if (!title || !scheduledAt) {
            return res.status(400).json({ error: 'Title and a valid date are required.' });
        }

        const event = await CalendarEvent.create({
            owner: req.user.userId,
            title: String(title).trim(),
            sessionType: sessionType === 'group' ? 'group' : 'private',
            scheduledAt,
            durationMinutes: Math.min(480, Math.max(15, Number(durationMinutes) || 45)),
            notes: String(notes || '').trim(),
            sourceType: 'manual',
            editable: true
        });

        emitRealtimeRefresh([req.user.userId], 'calendar-created');
        res.status(201).json({ message: 'Calendar session created.', event });
    } catch (error) {
        console.error('Calendar create error:', error);
        res.status(500).json({ error: 'Failed to create calendar session.' });
    }
});

app.put('/api/calendar/events/:id', authenticateToken, async (req, res) => {
    try {
        const event = await CalendarEvent.findOne({ _id: req.params.id, owner: req.user.userId });
        if (!event) return res.status(404).json({ error: 'Calendar event not found.' });

        if (event.sourceType === 'manual') {
            if (req.body.title !== undefined) event.title = String(req.body.title || '').trim() || event.title;
            if (req.body.sessionType !== undefined) event.sessionType = req.body.sessionType === 'group' ? 'group' : 'private';
            if (req.body.durationMinutes !== undefined) {
                const durationMinutes = Number(req.body.durationMinutes);
                if (durationMinutes > 0) event.durationMinutes = Math.min(480, Math.max(15, durationMinutes));
            }
            const scheduledAt = parseScheduledAt(req.body);
            if (scheduledAt) event.scheduledAt = scheduledAt;
            if (req.body.notes !== undefined) event.notes = String(req.body.notes || '').trim();
            await event.save();
            emitRealtimeRefresh([req.user.userId], 'calendar-updated');
            return res.status(200).json({ message: 'Calendar event updated.', event });
        }

        if (event.sourceType === 'booking') {
            const booking = await Booking.findById(event.sourceId);
            if (!booking) return res.status(404).json({ error: 'Booking not found.' });
            if (!booking.student.equals(req.user.userId) && !booking.mentor.equals(req.user.userId)) {
                return res.status(403).json({ error: 'Forbidden.' });
            }

            if (req.body.title !== undefined) booking.title = String(req.body.title || '').trim() || booking.title;
            if (req.body.durationMinutes !== undefined) {
                const durationMinutes = Number(req.body.durationMinutes);
                if (durationMinutes > 0) booking.durationMinutes = durationMinutes;
            }
            const scheduledAt = parseScheduledAt(req.body);
            if (scheduledAt) booking.scheduledAt = scheduledAt;
            await booking.save();
            await syncBookingCalendarEvents(booking);
            const refreshed = await CalendarEvent.findOne({ _id: event._id });
            emitRealtimeRefresh([booking.student, booking.mentor], 'calendar-booking-updated');
            return res.status(200).json({ message: 'Booking schedule updated.', event: refreshed });
        }

        if (event.sourceType === 'groupSession') {
            const group = await GroupSession.findById(event.sourceId);
            if (!group) return res.status(404).json({ error: 'Group session not found.' });
            if (!group.mentor.equals(req.user.userId)) {
                return res.status(403).json({ error: 'Only the mentor can edit this group session.' });
            }

            if (req.body.title !== undefined) group.title = String(req.body.title || '').trim() || group.title;
            if (req.body.durationMinutes !== undefined) {
                const durationMinutes = Number(req.body.durationMinutes);
                if (durationMinutes > 0) group.durationMinutes = Math.min(180, Math.max(15, durationMinutes));
            }
            const scheduledAt = parseScheduledAt(req.body);
            if (scheduledAt) group.scheduledAt = scheduledAt;
            await group.save();
            await syncGroupSessionCalendarEvents(group);
            const refreshed = await CalendarEvent.findOne({ _id: event._id });
            emitRealtimeRefresh([group.mentor, ...group.participants], 'calendar-group-updated');
            return res.status(200).json({ message: 'Group session updated.', event: refreshed });
        }

        res.status(400).json({ error: 'Unsupported calendar source.' });
    } catch (error) {
        console.error('Calendar update error:', error);
        res.status(500).json({ error: 'Failed to update calendar event.' });
    }
});

app.delete('/api/calendar/events/:id', authenticateToken, async (req, res) => {
    try {
        const event = await CalendarEvent.findOne({ _id: req.params.id, owner: req.user.userId });
        if (!event) return res.status(404).json({ error: 'Calendar event not found.' });

        if (event.sourceType === 'manual') {
            await event.deleteOne();
            emitRealtimeRefresh([req.user.userId], 'calendar-deleted');
            return res.status(200).json({ message: 'Calendar event deleted.' });
        }

        if (event.sourceType === 'booking') {
            const booking = await Booking.findById(event.sourceId);
            if (!booking) return res.status(404).json({ error: 'Booking not found.' });
            if (!booking.student.equals(req.user.userId) && !booking.mentor.equals(req.user.userId)) {
                return res.status(403).json({ error: 'Forbidden.' });
            }
            booking.status = 'cancelled';
            await refundBookingEscrow(booking);
            await booking.save();
            await syncBookingCalendarEvents(booking);
            emitRealtimeRefresh([booking.student, booking.mentor], 'calendar-booking-cancelled');
            return res.status(200).json({ message: 'Booking cancelled and removed from the calendar.' });
        }

        if (event.sourceType === 'groupSession') {
            const group = await GroupSession.findById(event.sourceId);
            if (!group) return res.status(404).json({ error: 'Group session not found.' });

            if (group.mentor.equals(req.user.userId)) {
                group.status = 'cancelled';
                await group.save();
                await syncGroupSessionCalendarEvents(group);
                emitRealtimeRefresh([group.mentor, ...group.participants], 'calendar-group-cancelled');
                return res.status(200).json({ message: 'Group session cancelled.' });
            }

            group.participants = group.participants.filter((participantId) => !participantId.equals(req.user.userId));
            if (group.participants.length < group.maxSpots && group.status === 'full') {
                group.status = 'open';
            }
            await group.save();
            await syncGroupSessionCalendarEvents(group);
            emitRealtimeRefresh([group.mentor, ...group.participants, req.user.userId], 'calendar-group-left');
            return res.status(200).json({ message: 'You left the group session.' });
        }

        res.status(400).json({ error: 'Unsupported calendar source.' });
    } catch (error) {
        console.error('Calendar delete error:', error);
        res.status(500).json({ error: 'Failed to delete calendar event.' });
    }
});

// GET: Mentor's own group sessions
app.get('/api/mentor/group-sessions', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId);
        if (!me || me.role !== 'mentor') return res.status(403).json({ error: 'Mentors only.' });
        const list = await GroupSession.find({ mentor: me._id }).sort({ scheduledAt: -1 });
        res.status(200).json(list);
    } catch (error) {
        res.status(500).json({ error: 'Failed to list your group sessions.' });
    }
});

// GET: Public list of upcoming group sessions
app.get('/api/group-sessions', async (req, res) => {
    try {
        const sessions = await GroupSession.find({
            status: { $in: ['open', 'full'] },
            scheduledAt: { $gte: new Date() }
        })
            .populate('mentor', 'name avatar country spokenLanguage specialty availability')
            .sort({ scheduledAt: 1 });
        res.status(200).json(sessions);
    } catch (error) {
        res.status(500).json({ error: 'Failed to list group sessions.' });
    }
});

// POST: Mentor creates a group session
app.post('/api/mentor/group-sessions', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId);
        if (!me || me.role !== 'mentor') return res.status(403).json({ error: 'Mentors only.' });

        const { title, topic, goalType, scheduledAt, durationMinutes, maxSpots } = req.body;
        if (!title || !scheduledAt) {
            return res.status(400).json({ error: 'Title and scheduled time are required.' });
        }
        const when = new Date(scheduledAt);
        if (Number.isNaN(when.getTime())) return res.status(400).json({ error: 'Invalid date.' });

        const g = await GroupSession.create({
            mentor: me._id,
            title: String(title).trim(),
            topic: topic || '',
            goalType: goalType || 'General Guidance',
            scheduledAt: when,
            durationMinutes: Math.min(180, Math.max(15, Number(durationMinutes) || 60)),
            maxSpots: Math.min(50, Math.max(2, Number(maxSpots) || 8))
        });
        await syncGroupSessionCalendarEvents(g);
        await syncMentorDerivedStats(me._id);
        emitRealtimeRefresh([me._id], 'group-session-created');
        const populated = await GroupSession.findById(g._id).populate('mentor', 'name avatar');
        res.status(201).json(populated);
    } catch (error) {
        console.error('Create group session error:', error);
        res.status(500).json({ error: 'Failed to create group session.' });
    }
});

// POST: Student joins a group session
app.post('/api/group-sessions/:id/join', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId);
        if (!me || me.role !== 'student') return res.status(403).json({ error: 'Students only.' });

        const g = await GroupSession.findById(req.params.id);
        if (!g) return res.status(404).json({ error: 'Session not found.' });
        if (g.status !== 'open') return res.status(400).json({ error: 'Session is not open for registration.' });
        if (g.scheduledAt < new Date()) return res.status(400).json({ error: 'Session has already started.' });

        const pid = me._id.toString();
        if (g.participants.some((p) => p.toString() === pid)) {
            return res.status(200).json(g);
        }
        if (g.participants.length >= g.maxSpots) {
            g.status = 'full';
            await g.save();
            return res.status(400).json({ error: 'Session is full.' });
        }
        g.participants.push(me._id);
        if (g.participants.length >= g.maxSpots) g.status = 'full';
        await g.save();
        await syncGroupSessionCalendarEvents(g);
        await syncMentorDerivedStats(g.mentor);
        emitRealtimeRefresh([g.mentor, me._id], 'group-session-joined');
        res.status(200).json(g);
    } catch (error) {
        console.error('Join group session error:', error);
        res.status(500).json({ error: 'Failed to join group session.' });
    }
});

app.put('/api/mentor/group-sessions/:id', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId);
        if (!me || me.role !== 'mentor') return res.status(403).json({ error: 'Mentors only.' });

        const group = await GroupSession.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group session not found.' });
        if (!group.mentor.equals(me._id)) return res.status(403).json({ error: 'Forbidden.' });

        if (req.body.title !== undefined) group.title = String(req.body.title || '').trim() || group.title;
        if (req.body.topic !== undefined) group.topic = String(req.body.topic || '').trim();
        if (req.body.goalType !== undefined) group.goalType = String(req.body.goalType || '').trim() || group.goalType;
        if (req.body.maxSpots !== undefined) {
            group.maxSpots = Math.min(50, Math.max(2, Number(req.body.maxSpots) || group.maxSpots));
        }
        if (req.body.durationMinutes !== undefined) {
            group.durationMinutes = Math.min(180, Math.max(15, Number(req.body.durationMinutes) || group.durationMinutes));
        }
        const nextDate = parseScheduledAt(req.body);
        if (nextDate) group.scheduledAt = nextDate;

        await group.save();
        await syncGroupSessionCalendarEvents(group);
        await syncMentorDerivedStats(group.mentor);
        emitRealtimeRefresh([group.mentor, ...group.participants], 'group-session-updated');
        res.status(200).json({ message: 'Group session updated.', session: group });
    } catch (error) {
        console.error('Update group session error:', error);
        res.status(500).json({ error: 'Failed to update group session.' });
    }
});

app.delete('/api/mentor/group-sessions/:id', authenticateToken, async (req, res) => {
    try {
        const me = await User.findById(req.user.userId);
        if (!me || me.role !== 'mentor') return res.status(403).json({ error: 'Mentors only.' });

        const group = await GroupSession.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group session not found.' });
        if (!group.mentor.equals(me._id)) return res.status(403).json({ error: 'Forbidden.' });

        group.status = 'cancelled';
        await group.save();
        await syncGroupSessionCalendarEvents(group);
        await syncMentorDerivedStats(group.mentor);
        emitRealtimeRefresh([group.mentor, ...group.participants], 'group-session-cancelled');
        res.status(200).json({ message: 'Group session cancelled.' });
    } catch (error) {
        console.error('Delete group session error:', error);
        res.status(500).json({ error: 'Failed to delete group session.' });
    }
});

// ============================
// ADMIN ENDPOINTS
// ============================

// Simple admin auth middleware (use a header for now)
const ADMIN_KEY = process.env.ADMIN_KEY || 'abroadly_admin_2024';
const requireAdmin = (req, res, next) => {
    const key = req.headers['x-admin-key'];
    if (key !== ADMIN_KEY) {
        return res.status(403).json({ error: 'Forbidden. Invalid admin key.' });
    }
    next();
};

// GET all users (full data for admin)
app.get('/api/admin/users', requireAdmin, async (req, res) => {
    try {
        const users = await User.find().select('-password').sort({ createdAt: -1 });
        res.status(200).json(users);
    } catch (error) {
        console.error('Admin fetch users error:', error);
        res.status(500).json({ error: 'Failed to fetch users.' });
    }
});

// DELETE a user by ID
app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
    try {
        const user = await User.findByIdAndDelete(req.params.id);
        if (!user) return res.status(404).json({ error: 'User not found.' });
        console.log(`Admin deleted user: ${user.email}`);
        res.status(200).json({ message: `User ${user.name} deleted successfully.` });
    } catch (error) {
        console.error('Admin delete user error:', error);
        res.status(500).json({ error: 'Failed to delete user.' });
    }
});

// UPDATE a user by ID (role, verification, country, specialty etc.)
app.put('/api/admin/users/:id', requireAdmin, async (req, res) => {
    try {
        const allowedFields = [
            'name', 'role', 'isVerified', 'isDocumentVerified', 'country', 'specialty',
            'hourlyRate', 'rating', 'bio', 'institution', 'yearsAbroad', 'expertise',
            'languages', 'spokenLanguage', 'completionRate', 'successRate', 'studentsHelped', 'totalSessions',
            'totalEarningsDZD', 'responseTime', 'isOnline', 'applicationStatus', 'adminRemarks'
        ];
        const updates = {};
        for (const key of allowedFields) {
            if (req.body[key] !== undefined) updates[key] = req.body[key];
        }
        const user = await User.findByIdAndUpdate(req.params.id, updates, { new: true }).select('-password');
        if (!user) return res.status(404).json({ error: 'User not found.' });
        console.log(`Admin updated user: ${user.email}`, updates);
        res.status(200).json({ message: 'User updated successfully.', user });
    } catch (error) {
        console.error('Admin update user error:', error);
        res.status(500).json({ error: 'Failed to update user.' });
    }
});

// MANUALLY VERIFY a user
app.post('/api/admin/verify/:id', requireAdmin, async (req, res) => {
    try {
        const user = await User.findByIdAndUpdate(req.params.id, { isVerified: true }, { new: true }).select('-password');
        if (!user) return res.status(404).json({ error: 'User not found.' });
        console.log(`Admin manually verified: ${user.email}`);
        res.status(200).json({ message: `${user.name} is now verified.`, user });
    } catch (error) {
        console.error('Admin verify error:', error);
        res.status(500).json({ error: 'Failed to verify user.' });
    }
});

// SEND MESSAGE to a user (sends an email)
app.post('/api/admin/message/:id', requireAdmin, async (req, res) => {
    const { subject, message } = req.body;
    if (!subject || !message) return res.status(400).json({ error: 'Subject and message are required.' });

    try {
        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ error: 'User not found.' });

        const mailOptions = {
            from: `"Abroadly Team" <${process.env.EMAIL_USER}>`,
            to: user.email,
            subject: `[Abroadly Admin] ${subject}`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                    <div style="background-color: #0B0F19; padding: 20px; text-align: center;">
                        <h2 style="color: #F5C97A; margin: 0;">Abroadly</h2>
                    </div>
                    <div style="padding: 30px; background-color: #ffffff; color: #374151;">
                        <h3 style="color: #111827;">Hello ${user.name},</h3>
                        <p style="font-size: 16px; line-height: 1.6; white-space: pre-line;">${message}</p>
                    </div>
                    <div style="background-color: #f3f4f6; padding: 15px; text-align: center; font-size: 12px; color: #9ca3af;">
                        &copy; ${new Date().getFullYear()} Abroadly. All rights reserved.
                    </div>
                </div>
            `
        };

        await transporter.sendMail(mailOptions);
        console.log(`Admin sent message to: ${user.email}`);
        res.status(200).json({ message: `Message sent to ${user.name} (${user.email}) successfully.` });
    } catch (error) {
        console.error('Admin send message error:', error);
        res.status(500).json({ error: 'Failed to send message.' });
    }
});

app.post('/api/admin/notifications/broadcast', requireAdmin, async (req, res) => {
    const { title, body, audience } = req.body;
    if (!title || !body) {
        return res.status(400).json({ error: 'Title and body are required.' });
    }

    try {
        const delivered = await broadcastAdminNotification({
            title: String(title).trim(),
            body: String(body).trim(),
            audience: ['all', 'students', 'mentors'].includes(audience) ? audience : 'all'
        });

        res.status(200).json({
            message: `Broadcast delivered to ${delivered} account${delivered === 1 ? '' : 's'}.`,
            delivered
        });
    } catch (error) {
        console.error('Admin broadcast error:', error);
        res.status(500).json({ error: 'Failed to broadcast admin notification.' });
    }
});

// ============================
// SOCKET.IO — WebRTC SIGNALING
// ============================

io.on('connection', (socket) => {
    console.log('Socket connected:', socket.id);

    // Register user as online by JWT
    socket.on('register', (token) => {
        try {
            const decoded = jwt.verify(token, process.env.SESSION_SECRET || 'abroadly_secure_secret');
            const userId = decoded.userId;
            onlineUsers.set(userId, socket.id);
            socket.userId = userId;
            socket.join(`user:${userId}`);
            console.log(`User ${userId} registered on socket ${socket.id}`);
        } catch (e) {
            console.log('Socket register failed:', e.message);
        }
    });

    // ── CALL REQUEST ──────────────────────────────────────────
    // User initiates a call to mentor after paying
    socket.on('call-request', ({ targetUserId, callerName, callType, offer }) => {
        const targetSocketId = onlineUsers.get(targetUserId);
        if (targetSocketId) {
            io.to(targetSocketId).emit('incoming-call', {
                callerId: socket.userId,
                callerName,
                callType,   // 'video' or 'audio'
                offer       // WebRTC SDP offer
            });
        } else {
            socket.emit('call-failed', { reason: 'User is offline or unavailable.' });
        }
    });

    // ── CALL ACCEPTED ─────────────────────────────────────────
    socket.on('call-accepted', ({ targetUserId, answer }) => {
        const targetSocketId = onlineUsers.get(targetUserId);
        if (targetSocketId) {
            io.to(targetSocketId).emit('call-answered', { answer });
        }
    });

    // ── CALL DECLINED ─────────────────────────────────────────
    socket.on('call-declined', ({ targetUserId }) => {
        const targetSocketId = onlineUsers.get(targetUserId);
        if (targetSocketId) {
            io.to(targetSocketId).emit('call-rejected');
        }
    });

    // ── ICE CANDIDATES ────────────────────────────────────────
    socket.on('ice-candidate', ({ targetUserId, candidate }) => {
        const targetSocketId = onlineUsers.get(targetUserId);
        if (targetSocketId) {
            io.to(targetSocketId).emit('ice-candidate', { candidate });
        }
    });

    // ── END CALL ──────────────────────────────────────────────
    socket.on('end-call', ({ targetUserId }) => {
        const targetSocketId = onlineUsers.get(targetUserId);
        if (targetSocketId) {
            io.to(targetSocketId).emit('call-ended');
        }
    });

    // ── DISCONNECT ────────────────────────────────────────────
    socket.on('disconnect', () => {
        if (socket.userId) {
            onlineUsers.delete(socket.userId);
            console.log(`User ${socket.userId} disconnected`);
        }
    });
});

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/abroadly')
    .then(() => console.log('✅ Connected to MongoDB successfully'))
    .catch(err => console.error('❌ MongoDB connection error:', err));

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => {
    console.log(`✅ Server + Socket.io running on http://localhost:${PORT}`);
});
