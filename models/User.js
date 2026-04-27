const mongoose = require('mongoose');

const SocialAccountSchema = new mongoose.Schema({
    provider: { type: String, enum: ['google', 'facebook'], required: true },
    providerId: { type: String, required: true },
    email: { type: String, default: '' },
    linkedAt: { type: Date, default: Date.now }
}, { _id: false });

const UserSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, default: '' },
    role: { type: String, enum: ['student', 'mentor'], default: 'student' },
    avatar: { type: String, default: '' },
    isVerified: { type: Boolean, default: false },
    signInProviders: { type: [String], default: ['email'] },
    socialAccounts: { type: [SocialAccountSchema], default: [] },

    // Admin Verification Flow
    applicationStatus: { type: String, enum: ['Pending', 'Approved', 'Rejected'], default: 'Pending' },
    adminRemarks: { type: String, default: '' },

    // ─── Financials & Wallet (Simulation) ──────────────────────────────────
    walletBalance: { type: Number, default: 0 },
    transactions: [{
        amount: { type: Number },
        type: { type: String, enum: ['credit', 'debit'] },
        description: { type: String },
        date: { type: Date, default: Date.now }
    }],

    // ─── Core Mentor Fields ─────────────────────────────────────────────────
    country: { type: String, default: '' },
    spokenLanguage: { type: String, default: '' },
    specialty: { type: String, default: '' },
    languages: { type: [String], default: [] },
    freeIntroSession: { type: Boolean, default: true },
    hourlyRate: { type: Number, default: 15 },       // in mentor's local currency
    rating: { type: Number, default: 0 },
    reviewsCount: { type: Number, default: 0 },
    points: { type: Number, default: 0 },
    isDocumentVerified: { type: Boolean, default: false },

    // ─── Extended Mentor Profile ─────────────────────────────────────────────
    bio: { type: String, default: '', maxlength: 2000 },
    institution: { type: String, default: '' },       // University / Workplace
    yearsAbroad: { type: Number, default: 1 },
    expertise: { type: [String], default: [] },       // ['Visa Application', 'CV Review', ...]

    // Pricing packages — e.g. [{name:'Intro', duration:30, priceDZD:1500, description:'...'}, ...]
    pricingPackages: {
        type: [{
            name: { type: String },
            duration: { type: Number },   // minutes
            priceDZD: { type: Number },
            priceUSD: { type: Number, default: 0 },
            currency: { type: String, default: 'DZD' },
            description: { type: String }
        }],
        default: []
    },

    sessionPricing: {
        type: {
            amountUSD: { type: Number, default: 0 },
            amountDZD: { type: Number, default: 0 },
            durationMinutes: { type: Number, default: 60 },
            exchangeRate: { type: Number, default: 0 },
            exchangeRateSource: { type: String, default: '' },
            exchangeRateFetchedAt: { type: Date, default: null }
        },
        default: () => ({
            amountUSD: 0,
            amountDZD: 0,
            durationMinutes: 60,
            exchangeRate: 0,
            exchangeRateSource: '',
            exchangeRateFetchedAt: null
        })
    },

    paymentProfile: {
        type: {
            preferredTopupMethod: {
                type: String,
                enum: ['card', 'paypal', 'bank_transfer', 'baridimob', 'ccp'],
                default: 'baridimob'
            },
            baridiMobNumber: { type: String, default: '' },
            ccpNumber: { type: String, default: '' },
            payoutMethod: {
                type: String,
                enum: ['baridimob', 'ccp', 'bank_transfer', 'paypal'],
                default: 'baridimob'
            }
        },
        default: () => ({
            preferredTopupMethod: 'baridimob',
            baridiMobNumber: '',
            ccpNumber: '',
            payoutMethod: 'baridimob'
        })
    },

    // Availability — weekly slots
    availability: {
        type: {
            timezone: { type: String, default: 'Africa/Algiers' },
            slots: [{
                day: { type: String },          // 'Monday', 'Tuesday' …
                startTime: { type: String },    // '09:00'
                endTime: { type: String }       // '12:00'
            }]
        },
        default: () => ({ timezone: 'Africa/Algiers', slots: [] })
    },

    // Policies
    policies: {
        type: {
            cancellation: { type: String, default: 'Free cancellation up to 24h before session.' },
            refund: { type: String, default: 'Full refund if cancelled 24h in advance.' },
            codeOfConduct: { type: String, default: 'Professional, respectful communication at all times.' }
        },
        default: () => ({})
    },

    // Performance
    completionRate: { type: Number, default: 100 },  // session completion %
    successRate: { type: Number, default: 100 },      // student success %
    responseTime: { type: String, default: '< 2h' },
    isOnline: { type: Boolean, default: false },
    studentsHelped: { type: Number, default: 0 },
    totalSessions: { type: Number, default: 0 },
    totalEarningsDZD: { type: Number, default: 0 },

    // Portfolio items (text descriptions)
    portfolio: { type: [String], default: [] }

}, { timestamps: true });

module.exports = mongoose.model('User', UserSchema);
