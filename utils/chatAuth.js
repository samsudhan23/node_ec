const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Users = require('../model/User');

function jwtSecret() {
  return process.env.JWT_SECRET || process.env.JWTSECRET || 'gc-chat-dev-secret-change-in-production';
}

async function userFromToken(token) {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, jwtSecret());
    const id = decoded.sub || decoded.id || decoded._id;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const user = await Users.findById(id).select('name email role isBlocked phoneNumber');
    if (!user || user.isBlocked) return null;
    return user;
  } catch {
    return null;
  }
}

async function resolveChatUser(req) {
  const authHeader = req.get('authorization') || req.get('Authorization') || '';
  const token =
    (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '') ||
    req.get('x-auth-token') ||
    req.query?.token ||
    '';
  const fromJwt = await userFromToken(token);
  if (fromJwt) return { user: fromJwt, mode: 'jwt' };

  const legacyId = req.get('x-user-id') || req.query?.userId || '';
  if (legacyId && mongoose.Types.ObjectId.isValid(legacyId)) {
    const user = await Users.findById(legacyId).select('name email role isBlocked phoneNumber');
    if (user && !user.isBlocked) return { user, mode: 'legacy' };
  }
  return { user: null, mode: 'guest' };
}

async function resolveSocketUser(auth = {}) {
  const token = auth.token || '';
  const fromJwt = await userFromToken(token);
  if (fromJwt) return fromJwt;

  const legacyId = auth.userId || '';
  if (legacyId && mongoose.Types.ObjectId.isValid(legacyId)) {
    const user = await Users.findById(legacyId).select('name email role isBlocked phoneNumber');
    if (user && !user.isBlocked) return user;
  }
  return null;
}

async function requireChatAdmin(req, res, next) {
  try {
    const { user } = await resolveChatUser(req);
    req.chatUser = user;
    if (!user || user.role !== 'admin') {
      return res.status(403).json({ success: false, code: 403, message: 'Admin access only' });
    }
    return next();
  } catch {
    return res.status(500).json({ success: false, code: 500, message: 'Server Error' });
  }
}

module.exports = {
  jwtSecret,
  userFromToken,
  resolveChatUser,
  resolveSocketUser,
  requireChatAdmin
};
