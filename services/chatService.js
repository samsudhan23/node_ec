const mongoose = require('mongoose');
const ChatConversation = require('../model/ChatConversation');
const ChatMessage = require('../model/ChatMessage');
const Orders = require('../model/placeOrderModel');

function sanitizeText(value, max = 4000) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, max);
}

function guestSessionId(raw) {
  const id = String(raw || '').trim().slice(0, 120);
  return id || null;
}

function canAccess(conv, user, guestId) {
  if (!conv) return false;
  if (user?.role === 'admin') return true;
  if (user && conv.customer && String(conv.customer._id || conv.customer) === String(user._id)) {
    return true;
  }
  if (conv.isGuest && guestId && conv.guestSessionId === guestId) return true;
  return false;
}

async function findOrCreateCustomerConversation(user, extras = {}) {
  let conv = await ChatConversation.findOne({
    customer: user._id,
    status: { $in: ['open', 'pending'] }
  }).sort({ updatedAt: -1 });

  if (!conv) {
    conv = await ChatConversation.create({
      customer: user._id,
      isGuest: false,
      status: 'open',
      orderRef: extras.orderRef || null,
      lastMessageAt: new Date()
    });
  } else if (extras.orderRef && !conv.orderRef) {
    conv.orderRef = extras.orderRef;
    await conv.save();
  }
  return conv;
}

async function findOrCreateGuestConversation(sessionId, extras = {}) {
  const sid = guestSessionId(sessionId);
  if (!sid) throw Object.assign(new Error('Guest session required'), { status: 400 });

  let conv = await ChatConversation.findOne({
    guestSessionId: sid,
    isGuest: true,
    status: { $in: ['open', 'pending'] }
  }).sort({ updatedAt: -1 });

  if (!conv) {
    conv = await ChatConversation.create({
      isGuest: true,
      guestSessionId: sid,
      guestName: sanitizeText(extras.guestName, 80) || null,
      guestEmail: sanitizeText(extras.guestEmail, 120) || null,
      status: 'open',
      orderRef: extras.orderRef || null,
      lastMessageAt: new Date()
    });
  } else {
    let dirty = false;
    if (extras.guestName && !conv.guestName) {
      conv.guestName = sanitizeText(extras.guestName, 80);
      dirty = true;
    }
    if (extras.guestEmail && !conv.guestEmail) {
      conv.guestEmail = sanitizeText(extras.guestEmail, 120);
      dirty = true;
    }
    if (extras.orderRef && !conv.orderRef) {
      conv.orderRef = sanitizeText(extras.orderRef, 100);
      dirty = true;
    }
    if (dirty) await conv.save();
  }
  return conv;
}

async function validateOrderRef(orderRef, user) {
  const ref = sanitizeText(orderRef, 100);
  if (!ref) return null;
  // Guests may mention an order id as text only — no private order lookup.
  if (!user || user.role === 'admin') return ref;
  if (!mongoose.Types.ObjectId.isValid(ref)) {
    throw Object.assign(new Error('Invalid order ID format'), { status: 400 });
  }
  const order = await Orders.findOne({ _id: ref, userId: user._id }).select('_id');
  if (!order) {
    throw Object.assign(new Error('Order not found for this account'), { status: 404 });
  }
  return String(order._id);
}

async function appendMessage({
  conversation,
  user,
  guestId,
  text,
  messageType = 'text',
  imageUrl = null,
  clientId = null,
  orderRef = null,
  senderName = null
}) {
  const conv =
    typeof conversation === 'string' || conversation instanceof mongoose.Types.ObjectId
      ? await ChatConversation.findById(conversation)
      : conversation;
  if (!conv) throw Object.assign(new Error('Conversation not found'), { status: 404 });
  if (!canAccess(conv, user, guestId)) {
    throw Object.assign(new Error('Access denied'), { status: 403 });
  }
  if (['resolved', 'closed'].includes(conv.status) && user?.role !== 'admin') {
    conv.status = 'open';
  }

  const cleanText = sanitizeText(text, 4000);
  if (!cleanText && !imageUrl) {
    throw Object.assign(new Error('Message cannot be empty'), { status: 400 });
  }

  if (clientId) {
    const existing = await ChatMessage.findOne({ conversation: conv._id, clientId: String(clientId).slice(0, 100) });
    if (existing) return { conversation: conv, message: existing, duplicate: true };
  }

  let role = 'guest';
  if (user?.role === 'admin') role = 'admin';
  else if (user) role = 'user';

  const name =
    sanitizeText(senderName, 80) ||
    (user ? user.name : conv.guestName) ||
    (role === 'admin' ? 'Support' : role === 'guest' ? 'Guest' : 'Customer');

  let validatedOrder = null;
  if (orderRef) {
    validatedOrder = await validateOrderRef(orderRef, user?.role === 'admin' ? null : user);
  }

  conv.messageSeq = (conv.messageSeq || 0) + 1;
  const seq = conv.messageSeq;

  const message = await ChatMessage.create({
    conversation: conv._id,
    sender: user?._id || null,
    senderRole: role,
    senderName: name,
    message: cleanText || (imageUrl ? 'Sent an image' : ''),
    messageType: imageUrl ? 'image' : messageType,
    imageUrl: imageUrl || null,
    orderRef: validatedOrder || conv.orderRef || null,
    clientId: clientId ? String(clientId).slice(0, 100) : null,
    seq,
    readBy: [role === 'admin' ? `admin:${user._id}` : user ? `user:${user._id}` : `guest:${guestId}`]
  });

  conv.lastMessageText = message.message.slice(0, 500);
  conv.lastMessageAt = message.createdAt || new Date();
  conv.lastMessageBy = role;
  if (validatedOrder) conv.orderRef = validatedOrder;

  if (role === 'admin') {
    conv.unreadByCustomer = (conv.unreadByCustomer || 0) + 1;
    if (conv.status === 'open') conv.status = 'pending';
    if (!conv.admin && user) conv.admin = user._id;
  } else {
    conv.unreadByAdmin = (conv.unreadByAdmin || 0) + 1;
    if (conv.status === 'resolved' || conv.status === 'closed') conv.status = 'open';
  }

  await conv.save();
  return { conversation: conv, message, duplicate: false };
}

async function markRead(conversationId, user, guestId) {
  const conv = await ChatConversation.findById(conversationId);
  if (!conv) throw Object.assign(new Error('Conversation not found'), { status: 404 });
  if (!canAccess(conv, user, guestId)) {
    throw Object.assign(new Error('Access denied'), { status: 403 });
  }

  const readerKey = user?.role === 'admin'
    ? `admin:${user._id}`
    : user
      ? `user:${user._id}`
      : `guest:${guestId}`;

  await ChatMessage.updateMany(
    { conversation: conv._id, readBy: { $ne: readerKey } },
    { $addToSet: { readBy: readerKey } }
  );

  if (user?.role === 'admin') conv.unreadByAdmin = 0;
  else conv.unreadByCustomer = 0;
  await conv.save();
  return conv;
}

async function listForAdmin({ status, search, page = 1, limit = 30 } = {}) {
  const query = {};
  if (status && status !== 'all') query.status = status;
  if (search) {
    const q = sanitizeText(search, 80);
    query.$or = [
      { guestName: new RegExp(q, 'i') },
      { guestEmail: new RegExp(q, 'i') },
      { lastMessageText: new RegExp(q, 'i') },
      { orderRef: new RegExp(q, 'i') }
    ];
    if (mongoose.Types.ObjectId.isValid(q)) {
      query.$or.push({ _id: q }, { customer: q });
    }
  }

  const skip = (Math.max(1, page) - 1) * Math.min(100, Math.max(1, limit));
  const [conversations, total] = await Promise.all([
    ChatConversation.find(query)
      .populate('customer', 'name email phoneNumber role')
      .populate('admin', 'name email')
      .sort({ lastMessageAt: -1 })
      .skip(skip)
      .limit(Math.min(100, Math.max(1, limit)))
      .lean(),
    ChatConversation.countDocuments(query)
  ]);

  return { conversations, total, page: Math.max(1, page), limit: Math.min(100, Math.max(1, limit)) };
}

async function myUnread(user, guestId) {
  if (user?.role === 'admin') {
    const unread = await ChatConversation.aggregate([
      { $group: { _id: null, total: { $sum: '$unreadByAdmin' } } }
    ]);
    return { unread: unread[0]?.total || 0 };
  }
  if (user) {
    const unread = await ChatConversation.aggregate([
      { $match: { customer: user._id } },
      { $group: { _id: null, total: { $sum: '$unreadByCustomer' } } }
    ]);
    return { unread: unread[0]?.total || 0 };
  }
  if (guestId) {
    const unread = await ChatConversation.aggregate([
      { $match: { guestSessionId: guestId, isGuest: true } },
      { $group: { _id: null, total: { $sum: '$unreadByCustomer' } } }
    ]);
    return { unread: unread[0]?.total || 0 };
  }
  return { unread: 0 };
}

async function updateStatus(conversationId, status, user) {
  if (!['open', 'pending', 'resolved', 'closed'].includes(status)) {
    throw Object.assign(new Error('Invalid status'), { status: 400 });
  }
  const conv = await ChatConversation.findById(conversationId);
  if (!conv) throw Object.assign(new Error('Conversation not found'), { status: 404 });
  if (user?.role !== 'admin') {
    throw Object.assign(new Error('Admin access only'), { status: 403 });
  }
  conv.status = status;
  if (!conv.admin) conv.admin = user._id;
  await conv.save();
  return conv;
}

module.exports = {
  sanitizeText,
  guestSessionId,
  canAccess,
  findOrCreateCustomerConversation,
  findOrCreateGuestConversation,
  validateOrderRef,
  appendMessage,
  markRead,
  listForAdmin,
  myUnread,
  updateStatus
};
