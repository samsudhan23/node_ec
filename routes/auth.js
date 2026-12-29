const express = require('express');
const otpGenerator = require('otp-generator');
const router = express.Router();
const bcrypt = require('bcrypt')
const Users = require('../model/User');
const sendOTPMail = require('../utils/mailer');
const Otp = require('../model/Otp');
const crypto = require('crypto');
const membershipService = require('../services/membershipService');
const appSettingsService = require('../services/appSettingsService');

router.post("/auth/send-otp", async (req, res) => {
    try {
        const { email, phoneNumber } = req.body;
        const otp = otpGenerator.generate(6, { upperCaseAlphabets: false, specialChars: false });
        const appSettings = await appSettingsService.getSettings();
        if (appSettings.otpEmailEnabled === false) {
            return res.status(403).json({ message: 'OTP email delivery is currently disabled' });
        }
        const expiryMinutes = Math.max(1, Number(appSettings.otpExpiryMinutes) || 5);
        const otpExpiry = Date.now() + expiryMinutes * 60 * 1000;
        await Otp.create({ email, otp, otpExpiry })
        await sendOTPMail(email, otp, undefined, true, expiryMinutes);
        return res.status(200).json({ message: 'OTP sent to email' });
    } catch (err) {
        console.error('Error sending OTP:', err);
        return res.status(500).json({ message: 'Server Error' });
    }
})

router.post("/auth/verify-otp", async (req, res) => {
    const { name, phoneNumber, email, password, otp, dateOfBirth } = req.body;

    try {
        const appSettings = await appSettingsService.getSettings();
        if (appSettings.allowRegistration === false) {
            return res.status(403).json({ message: 'New registrations are currently disabled' });
        }
        const minLength = Math.max(6, Number(appSettings.passwordMinLength) || 6);
        if (!password || String(password).length < minLength) {
            return res.status(400).json({ message: `Password must be at least ${minLength} characters` });
        }

        const existingUser = await Users.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ message: 'User already exists' });
        }

        // OTP Verification
        const validOtp = await Otp.findOne({ email, otp });
        if (!validOtp) {
            return res.status(400).json({ message: 'Invalid OTP' });
        }

        // Check for OTP expiry
        if (!validOtp.otpExpiry || new Date(validOtp.otpExpiry).getTime() < Date.now()) {
            await Otp.deleteMany({ email });
            return res.status(400).json({ message: 'OTP expired' });
        }

        await Otp.deleteMany({ email });

        // Encrypt Password and Create User
        const hashedPassword = await bcrypt.hash(password, 10);
        const newUser = new Users({ name, email, password: hashedPassword, phoneNumber, dateOfBirth });
        await newUser.save();
        try {
            await membershipService.startTrialForUser(newUser.id);
        } catch (membershipError) {
            console.error('Membership trial start failed:', membershipError.message);
        }

        return res.status(200).json({
            message: 'OTP verified successfully',
            result: newUser.id,
            name,
            email,
            dateOfBirth,
            code: 200,
        });

    } catch (err) {
        console.error('Error verifying OTP:', err);
        return res.status(500).json({ message: 'Server Error', error: err.message });
    }
});


router.post("/auth/register", async (req, res) => {
    const { name, phoneNumber, email, password, dateOfBirth } = req.body;

    try {
        const appSettings = await appSettingsService.getSettings();
        if (appSettings.allowRegistration === false) {
            return res.status(403).json({ message: 'New registrations are currently disabled' });
        }
        let user = await Users.findOne({ email });
        if (user) {
            return res.status(400).json({ message: 'User already exists' })
        }
        // user = new Users({ name, email, password, phoneNumber })
        // await user.save();
        return res.status(200).json({ message: 'User Registered Succesfully', name, phoneNumber, email, dateOfBirth, code: 200 })
    } catch (err) {
       return res.status(500).json({ message: 'Server Error' })
    }
});

router.post("/auth/login", async (req, res) => {
    const { email, password } = req.body;
    try {
        let user = await Users.findOne({ email });
        if (!user) {
            return res.status(400).json({ message: 'Invalid Email' })
        }
        if (user.isBlocked === true) {
            return res.status(404).json({ message: 'Invalid User' })
        }
        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(400).json({ message: 'Invalid password' });
        }
        await user.save();
        if (user.role === 'user') {
            try {
                await membershipService.ensureMembershipForUser(user.id);
            } catch (membershipError) {
                console.error('Membership ensure failed:', membershipError.message);
            }
        }
        return res.status(200).json({ message: 'Login Successfully', result: { id: user.id, email: user.email, role: user.role, isBlocked: user.isBlocked }, code: 200 })
    }
    catch (err) {
       return res.status(500).json({ message: 'Server Error' })
    }
})

// POST: Request reset
router.post('/auth/forgot-password', async (req, res) => {
    const { email } = req.body;

    try {
        const user = await Users.findOne({ email });
        if (!user) return res.status(404).json({ message: 'User not found' });

        const token = crypto.randomBytes(20).toString('hex');

        user.resetToken = token;
        const appSettings = await appSettingsService.getSettings();
        const resetMinutes = Math.max(5, Number(appSettings.resetTokenExpiryMinutes) || 60);
        user.resetTokenExpiry = Date.now() + resetMinutes * 60 * 1000;
        await user.save();

        const resetUrl = `https://final-gc-cloths-1hwj.vercel.app/reset-password/${token}`;
        const html = `<p>Click the link below to reset your password:</p><a href="${resetUrl}">${resetUrl}</a>`;

        await sendOTPMail(user.email, html, 'Reset Password', false);
        return res.status(200).json({ message: 'Reset link sent to your email' });

    } catch (err) {
        console.error(err);
       return res.status(500).json({ message: 'Server error' });
    }
});

router.post('/auth/reset-password/:token', async (req, res) => {
    const { token } = req.params;
    const { newPassword } = req.body;

    try {
        const user = await Users.findOne({
            resetToken: token,
            resetTokenExpiry: { $gt: Date.now() }
        });

        if (!user) return res.status(400).json({ message: 'Invalid or expired token' });

        const appSettings = await appSettingsService.getSettings();
        const minLength = Math.max(6, Number(appSettings.passwordMinLength) || 6);
        if (!newPassword || String(newPassword).length < minLength) {
            return res.status(400).json({ message: `Password must be at least ${minLength} characters` });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);
        user.password = hashedPassword;
        user.resetToken = undefined;
        user.resetTokenExpiry = undefined;
        await user.save();

        return res.status(200).json({ message: 'Password reset successfully' });

    } catch (err) {
       return res.status(500).json({ message: 'Server error' });
    }
});

module.exports = router;
