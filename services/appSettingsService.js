const AppSettings = require('../model/AppSettings');

const DEFAULTS = {
    storeName: 'GC Cloths',
    storeTagline: 'Fashion that fits every day',
    supportTitle: 'GC Cloths Support',
    timezone: 'Asia/Kolkata',
    locale: 'en-IN',
    currencyCode: 'INR',
    currencySymbol: '₹',
    contactEmail: '',
    contactPhone: '',
    supportHours: 'Mon–Sat, 10:00 AM – 7:00 PM',
    storeAddress: '',
    storeCity: '',
    storeCountry: 'India',
    lowStockThreshold: 5,
    trendingWishlistThreshold: 2,
    minOrderAmount: 0,
    allowOrderCancellation: true,
    enableCod: true,
    enableOnline: true,
    deliveryChargePerItem: 100,
    estimatedDeliveryDays: 7,
    freeShippingMinAmount: 0,
    defaultCountry: 'India',
    otpEmailEnabled: true,
    chatSupportEnabled: true,
    restockNotifyEnabled: true,
    allowRegistration: true,
    otpExpiryMinutes: 5,
    passwordMinLength: 6,
    resetTokenExpiryMinutes: 60,
    pageTitle: 'GC',
    metaDescription: 'Shop clothing and everyday fashion at GC Cloths.',
    metaKeywords: 'clothing, fashion, GC Cloths'
};

const STRING_FIELDS = [
    'storeName', 'storeTagline', 'supportTitle', 'timezone', 'locale', 'currencyCode', 'currencySymbol',
    'contactEmail', 'contactPhone', 'supportHours', 'storeAddress', 'storeCity', 'storeCountry',
    'defaultCountry', 'pageTitle', 'metaDescription', 'metaKeywords'
];

const REQUIRED_STRINGS = {
    storeName: 'Store name is required',
    supportTitle: 'Support title is required',
    timezone: 'Timezone is required',
    locale: 'Locale is required',
    currencyCode: 'Currency code is required',
    currencySymbol: 'Currency symbol is required',
    defaultCountry: 'Default country is required',
    pageTitle: 'Page title is required'
};

const NUMBER_FIELDS = {
    lowStockThreshold: { min: 0, message: 'Low stock threshold cannot be negative' },
    trendingWishlistThreshold: { min: 1, message: 'Trending wishlist threshold must be at least 1' },
    minOrderAmount: { min: 0, message: 'Minimum order amount cannot be negative' },
    deliveryChargePerItem: { min: 0, message: 'Delivery charge must be 0 or more' },
    estimatedDeliveryDays: { min: 1, message: 'Estimated delivery days must be at least 1' },
    freeShippingMinAmount: { min: 0, message: 'Free shipping amount cannot be negative' },
    otpExpiryMinutes: { min: 1, message: 'OTP expiry must be at least 1 minute' },
    passwordMinLength: { min: 6, max: 32, message: 'Password minimum length must be between 6 and 32' },
    resetTokenExpiryMinutes: { min: 5, message: 'Password reset expiry must be at least 5 minutes' }
};

const BOOLEAN_FIELDS = [
    'allowOrderCancellation', 'enableCod', 'enableOnline', 'otpEmailEnabled',
    'chatSupportEnabled', 'restockNotifyEnabled', 'allowRegistration'
];

function fail(message) {
    const error = new Error(message);
    error.status = 400;
    throw error;
}

function valueOrDefault(settings, key) {
    const value = settings?.[key];
    return value === undefined || value === null ? DEFAULTS[key] : value;
}

async function getSettings() {
    let settings = await AppSettings.findOne({ key: 'default' });
    if (!settings) {
        settings = await AppSettings.create({ key: 'default', ...DEFAULTS });
        return settings;
    }

    let dirty = false;
    Object.keys(DEFAULTS).forEach((key) => {
        if (settings[key] === undefined || settings[key] === null) {
            settings[key] = DEFAULTS[key];
            dirty = true;
        }
    });
    if (dirty) {
        await settings.save();
    }
    return settings;
}

function serialize(settings) {
    const result = {};
    STRING_FIELDS.forEach((key) => {
        result[key] = String(valueOrDefault(settings, key) ?? '');
    });
    result.currencyCode = String(result.currencyCode || DEFAULTS.currencyCode).toUpperCase();
    Object.keys(NUMBER_FIELDS).forEach((key) => {
        result[key] = Number(valueOrDefault(settings, key));
    });
    BOOLEAN_FIELDS.forEach((key) => {
        const value = settings?.[key];
        result[key] = value === undefined || value === null ? DEFAULTS[key] : Boolean(value);
    });
    return result;
}

function serializePublic(settings) {
    const all = serialize(settings);
    return {
        storeName: all.storeName,
        storeTagline: all.storeTagline,
        supportTitle: all.supportTitle,
        timezone: all.timezone,
        locale: all.locale,
        currencyCode: all.currencyCode,
        currencySymbol: all.currencySymbol,
        contactEmail: all.contactEmail,
        contactPhone: all.contactPhone,
        supportHours: all.supportHours,
        lowStockThreshold: all.lowStockThreshold,
        trendingWishlistThreshold: all.trendingWishlistThreshold,
        minOrderAmount: all.minOrderAmount,
        allowOrderCancellation: all.allowOrderCancellation,
        enableCod: all.enableCod,
        enableOnline: all.enableOnline,
        deliveryChargePerItem: all.deliveryChargePerItem,
        estimatedDeliveryDays: all.estimatedDeliveryDays,
        freeShippingMinAmount: all.freeShippingMinAmount,
        defaultCountry: all.defaultCountry,
        chatSupportEnabled: all.chatSupportEnabled,
        restockNotifyEnabled: all.restockNotifyEnabled,
        allowRegistration: all.allowRegistration,
        otpExpiryMinutes: all.otpExpiryMinutes,
        passwordMinLength: all.passwordMinLength,
        pageTitle: all.pageTitle,
        metaDescription: all.metaDescription,
        metaKeywords: all.metaKeywords
    };
}

function sanitize(body = {}, current = {}) {
    const next = serialize(current);
    const payload = body || {};

    STRING_FIELDS.forEach((key) => {
        if (!Object.prototype.hasOwnProperty.call(payload, key)) return;
        const value = String(payload[key] ?? '').trim();
        if (REQUIRED_STRINGS[key] && !value) fail(REQUIRED_STRINGS[key]);
        next[key] = key === 'currencyCode' ? value.toUpperCase() : value;
    });

    Object.entries(NUMBER_FIELDS).forEach(([key, rule]) => {
        if (!Object.prototype.hasOwnProperty.call(payload, key)) return;
        const value = Number(payload[key]);
        if (Number.isNaN(value) || value < rule.min || (rule.max !== undefined && value > rule.max)) {
            fail(rule.message);
        }
        next[key] = value;
    });

    BOOLEAN_FIELDS.forEach((key) => {
        if (!Object.prototype.hasOwnProperty.call(payload, key)) return;
        next[key] = Boolean(payload[key]);
    });

    if (!next.enableCod && !next.enableOnline) {
        fail('Enable at least one payment method');
    }

    return next;
}

function integrations() {
    return {
        razorpayConfigured: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
        emailConfigured: Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS),
        cloudinaryConfigured: Boolean(process.env.CLOUD_NAME && process.env.API_KEY && process.env.API_SECRET)
    };
}

module.exports = {
    DEFAULTS,
    getSettings,
    serialize,
    serializePublic,
    sanitize,
    integrations
};
