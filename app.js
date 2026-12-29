require('dotenv').config();

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bodyParser = require('body-parser');
const connectDB = require('./config/db');
const cloudinary = require('./utils/cloudinary');
const { initChatSocket } = require('./utils/chatSocket');

// Import Routes (after dotenv so Cloudinary credentials are available)
const routes = require('./routes/auth');
const caregoryRoutes = require('./routes/categoryRoutes');
const productRoutes = require('./routes/productRoutes');
const usersRoutes = require('./routes/userMangement');
const cartRoutes = require('./routes/cart');
const wishListRoutes = require('./routes/wishlistRoutes');
const orderListRoutes = require('./routes/orderManagementRoutes');
const productVariantRoutes = require('./routes/productVariantRoutes');
const wareHouseRoutes = require('./routes/warehouseRoutes');
const supplierRoutes = require('./routes/supplierRoutes');
const purchaseOrderRouted = require('./routes/purchaseOrderRoutes');
const notifyRouted = require('./routes/NotifyRoutes');
const deliveryAddressRoutes = require('./routes/deliveryAddressRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const chatRoutes = require('./routes/chat');
const membershipRoutes = require('./routes/membershipRoutes');
const membershipService = require('./services/membershipService');
const settingsRoutes = require('./routes/settingsRoutes');
const appSettingsService = require('./services/appSettingsService');
const Otp = require('./model/Otp');

if (!process.env.CLOUD_NAME || !process.env.API_KEY || !process.env.API_SECRET) {
    console.error('Missing Cloudinary env vars: CLOUD_NAME, API_KEY, API_SECRET');
} else if (!cloudinary.config().cloud_name) {
    console.error('Cloudinary failed to initialize. Check your .env file.');
} else {
    console.log(`Cloudinary ready (cloud: ${cloudinary.config().cloud_name})`);
}

const app = express();
connectDB().then(async () => {
    await membershipService.getSettings();
    await membershipService.seedDefaultPlans();
    await membershipService.expireDueMemberships();
    await appSettingsService.getSettings();
    try {
        const indexes = await Otp.collection.indexes();
        const createdTtl = indexes.find((index) => index.key?.createdAt === 1 && index.expireAfterSeconds);
        if (createdTtl?.name) {
            await Otp.collection.dropIndex(createdTtl.name);
        }
        await Otp.collection.createIndex({ otpExpiry: 1 }, { expireAfterSeconds: 0, name: 'otpExpiry_ttl' });
    } catch (otpIndexError) {
        console.error('OTP expiry index setup failed:', otpIndexError.message);
    }
}).catch((error) => {
    console.error('Membership bootstrap failed:', error.message);
});
app.use(express.json({ limit: '2mb' }));
app.use(cors({ origin: true, credentials: true }));
app.use(bodyParser.json({ limit: '2mb' }));

app.get('/api/health/upload', (req, res) => {
    const config = cloudinary.config();
    res.json({
        storage: 'cloudinary',
        cloudName: config.cloud_name || null,
        configured: Boolean(config.cloud_name && config.api_key && config.api_secret),
        deleteGalleryImageRoute: 'POST /api/deleteGalleryImage',
    });
});

// Routes
app.use('/api', routes);
app.use('/api', caregoryRoutes);
app.use('/api', productRoutes);
app.use('/api', usersRoutes);
app.use('/api', cartRoutes);
app.use('/api', wishListRoutes);
app.use('/api', orderListRoutes);
app.use('/api', productVariantRoutes);
app.use('/api', wareHouseRoutes);
app.use('/api', supplierRoutes);
app.use('/api', purchaseOrderRouted);
app.use('/api', notifyRouted);
app.use('/api', deliveryAddressRoutes);
app.use('/api', dashboardRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api', membershipRoutes);
app.use('/api', settingsRoutes);

const PORT = process.env.PORT || 5000;

const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: true, methods: ['GET', 'POST'] }
});
app.set('io', io);
initChatSocket(io);

server.listen(PORT, () => {
    console.log(`Server running at http://127.0.0.1:${PORT}`);
});

setInterval(() => {
    membershipService.expireDueMemberships().catch((error) => {
        console.error('Membership expiry job failed:', error.message);
    });
}, 15 * 60 * 1000);
