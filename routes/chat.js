const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const ChatConversation = require('../model/ChatConversation');
const ChatMessage = require('../model/ChatMessage');
const { resolveChatUser, requireChatAdmin } = require('../utils/chatAuth');
const chatSvc = require('../services/chatService');
const { supportOnline } = require('../utils/chatSocket');
const uploadChat = require('../utils/multerChat');
const { getFileUrl } = require('../utils/cloudinaryImage');

function ioOf(req) {
  return req.app.get('io');
}

function emitForConversation(req, conversationId, event, payload, conversation = null) {
  const io = ioOf(req);
  if (!io) return;
  const cid = String(conversationId);
  // Everyone who opened this thread
  io.to(cid).emit(event, payload);
  // Also fan-out to personal rooms so replies arrive even before chat:join
  if (conversation?.customer) {
    io.to(`user:${conversation.customer}`).emit(event, payload);
  }
  if (conversation?.guestSessionId) {
    io.to(`guest:${conversation.guestSessionId}`).emit(event, payload);
  }
  io.to('admins').emit('chat:inbox-update', { conversationId: cid });
}

async function optionalUser(req, res, next) {
  try {
    const { user } = await resolveChatUser(req);
    req.chatUser = user;
    next();
  } catch (e) {
    next(e);
  }
}

function guestSessionFrom(req) {
  return chatSvc.guestSessionId(
    req.get('x-guest-session') || req.query.guestSessionId || req.body?.guestSessionId
  );
}

function serializeMessage(m) {
  const o = typeof m.toObject === 'function' ? m.toObject() : m;
  return o;
}

router.get('/support-status', (req, res) => {
  return res.json({
    success: true,
    online: supportOnline(),
    label: supportOnline()
      ? 'Support is online'
      : 'Support typically replies within a few hours'
  });
});

router.get('/mine', optionalUser, async (req, res) => {
  try {
    let conv = null;
    if (req.chatUser && req.chatUser.role !== 'admin') {
      // Logged-in customers: reuse open/pending thread, create on demand if missing.
      conv = await ChatConversation.findOne({
        customer: req.chatUser._id,
        status: { $in: ['open', 'pending'] }
      }).sort({ updatedAt: -1 });
      if (!conv) {
        conv = await chatSvc.findOrCreateCustomerConversation(req.chatUser);
      }
    } else if (guestSessionFrom(req)) {
      // Guests: only return an existing thread so the UI can collect a name first.
      conv = await ChatConversation.findOne({
        guestSessionId: guestSessionFrom(req),
        isGuest: true,
        status: { $in: ['open', 'pending', 'resolved'] }
      }).sort({ updatedAt: -1 });
    }
    if (!conv) return res.json({ success: true, conversation: null, messages: [] });
    const messages = await ChatMessage.find({ conversation: conv._id })
      .populate('sender', 'name email role')
      .sort({ seq: 1 })
      .lean();
    return res.json({ success: true, conversation: conv, messages });
  } catch (e) {
    console.error(e);
    return res.status(e.status || 500).json({ success: false, message: e.message || 'Server Error' });
  }
});

router.get('/conversations', optionalUser, async (req, res) => {
  try {
    if (req.chatUser?.role === 'admin') {
      const { status, search, page, limit } = req.query;
      const r = await chatSvc.listForAdmin({
        status,
        search,
        page: Number(page) || 1,
        limit: Math.min(100, Number(limit) || 30)
      });
      return res.json({
        success: true,
        code: 200,
        conversations: r.conversations,
        total: r.total,
        page: r.page,
        limit: r.limit
      });
    }

    let convs = [];
    if (req.chatUser) {
      convs = await ChatConversation.find({ customer: req.chatUser._id })
        .populate('customer', 'name email phoneNumber')
        .populate('admin', 'name email')
        .sort({ updatedAt: -1 })
        .lean();
    } else if (guestSessionFrom(req)) {
      convs = await ChatConversation.find({
        guestSessionId: guestSessionFrom(req),
        isGuest: true
      })
        .sort({ updatedAt: -1 })
        .lean();
    }
    return res.json({ success: true, code: 200, conversations: convs, count: convs.length });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
});

router.get('/conversations/unread-counts', optionalUser, async (req, res) => {
  try {
    const u = await chatSvc.myUnread(req.chatUser, guestSessionFrom(req));
    return res.json({
      success: true,
      unread: u.unread,
      unreadCounts: {
        customer: req.chatUser?.role === 'admin' ? 0 : u.unread,
        admin: req.chatUser?.role === 'admin' ? u.unread : 0
      }
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
});

router.get('/conversations/:id', optionalUser, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid conversation id' });
    }
    const conv = await ChatConversation.findById(req.params.id)
      .populate('customer', 'name email phoneNumber role')
      .populate('admin', 'name email role');
    if (!conv) return res.status(404).json({ success: false, message: 'Conversation not found' });
    if (!chatSvc.canAccess(conv, req.chatUser, guestSessionFrom(req))) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }
    const messages = await ChatMessage.find({ conversation: conv._id })
      .populate('sender', 'name email role')
      .sort({ seq: 1 })
      .lean();
    return res.json({ success: true, conversation: conv, messages });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
});

router.post('/conversations', optionalUser, async (req, res) => {
  try {
    const { orderRef, guestName, guestEmail } = req.body || {};
    let conv;
    let sid = guestSessionFrom(req);

    if (req.chatUser && req.chatUser.role !== 'admin') {
      const validated = orderRef
        ? await chatSvc.validateOrderRef(orderRef, req.chatUser)
        : null;
      conv = await chatSvc.findOrCreateCustomerConversation(req.chatUser, { orderRef: validated });
    } else if (req.chatUser?.role === 'admin') {
      return res.status(400).json({ success: false, message: 'Admins reply inside an existing conversation' });
    } else {
      sid = sid || `g-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      conv = await chatSvc.findOrCreateGuestConversation(sid, { guestName, guestEmail, orderRef });
      res.setHeader('x-guest-session', sid);
    }

    const populated = await ChatConversation.findById(conv._id).lean();
    return res.json({
      success: true,
      conversation: populated,
      guestSessionId: populated.guestSessionId || sid || undefined
    });
  } catch (e) {
    console.error(e);
    return res.status(e.status || 500).json({ success: false, message: e.message || 'Server Error' });
  }
});

router.post('/messages', optionalUser, (req, res) => {
  uploadChat.single('file')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'Upload failed' });
    }
    try {
      const text = String(req.body?.message || req.body?.text || '').trim();
      const clientId = req.body?.clientId ? String(req.body.clientId).slice(0, 100) : null;
      const orderRef = req.body?.orderRef ? String(req.body.orderRef).slice(0, 100) : undefined;
      const { guestName, guestEmail } = req.body || {};
      let conversationId = req.body?.conversationId || null;
      const guestId = guestSessionFrom(req);
      let conv = null;

      if (conversationId) {
        if (!mongoose.Types.ObjectId.isValid(conversationId)) {
          return res.status(400).json({ success: false, message: 'Invalid conversation id' });
        }
        conv = await ChatConversation.findById(conversationId);
        if (!conv) return res.status(404).json({ success: false, message: 'Conversation not found' });
        if (!chatSvc.canAccess(conv, req.chatUser, guestId)) {
          return res.status(403).json({ success: false, message: 'Access denied' });
        }
      } else if (req.chatUser && req.chatUser.role !== 'admin') {
        conv = await chatSvc.findOrCreateCustomerConversation(req.chatUser, { orderRef });
      } else if (req.chatUser?.role === 'admin') {
        return res.status(400).json({ success: false, message: 'conversationId required for admin replies' });
      } else {
        const sid = guestId || `g-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        conv = await chatSvc.findOrCreateGuestConversation(sid, { guestName, guestEmail, orderRef });
        res.setHeader('x-guest-session', sid);
      }

      let imageUrl = null;
      if (req.file) {
        imageUrl = getFileUrl(req.file);
        if (!imageUrl) {
          return res.status(400).json({ success: false, message: 'Image upload failed' });
        }
      }

      const result = await chatSvc.appendMessage({
        conversation: conv,
        user: req.chatUser,
        guestId: guestSessionFrom(req) || conv.guestSessionId,
        text,
        imageUrl,
        clientId,
        orderRef,
        senderName: req.chatUser?.name || guestName
      });

      const message = serializeMessage(result.message);
      // Ensure conversation id is a plain string for Angular comparisons
      if (message && message.conversation) {
        message.conversation = String(message.conversation._id || message.conversation);
      }
      emitForConversation(
        req,
        result.conversation._id,
        'chat:message',
        {
          message,
          conversationId: String(result.conversation._id),
          duplicate: !!result.duplicate
        },
        result.conversation
      );

      if (result.message.senderRole !== 'admin') {
        const io = ioOf(req);
        io?.to('admins').emit('chat:notify', {
          type: 'customer_message',
          conversationId: String(result.conversation._id),
          preview: result.message.message?.slice(0, 120)
        });
      } else {
        const io = ioOf(req);
        const room = result.conversation.customer
          ? `user:${result.conversation.customer}`
          : `guest:${result.conversation.guestSessionId}`;
        if (room) {
          io?.to(room).emit('chat:notify', {
            type: 'support_reply',
            conversationId: String(result.conversation._id),
            preview: result.message.message?.slice(0, 120)
          });
        }
      }

      return res.status(result.duplicate ? 200 : 201).json({
        success: true,
        message,
        conversation: result.conversation,
        duplicate: !!result.duplicate
      });
    } catch (e) {
      console.error(e);
      return res.status(e.status || 500).json({ success: false, message: e.message || 'Server Error' });
    }
  });
});

router.post('/conversations/:id/read', optionalUser, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid conversation id' });
    }
    const conv = await chatSvc.markRead(req.params.id, req.chatUser, guestSessionFrom(req));
    const io = ioOf(req);
    io?.to(String(req.params.id)).emit('chat:read', {
      conversationId: String(req.params.id),
      role: req.chatUser?.role === 'admin' ? 'admin' : req.chatUser ? 'user' : 'guest'
    });
    return res.json({ success: true, conversation: conv });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.message || 'Server Error' });
  }
});

router.post('/conversations/:id/status', requireChatAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid conversation id' });
    }
    const conv = await chatSvc.updateStatus(req.params.id, req.body?.status, req.chatUser);
    const io = ioOf(req);
    io?.to(String(req.params.id)).emit('chat:status', {
      conversationId: String(req.params.id),
      status: conv.status
    });
    io?.to('admins').emit('chat:inbox-update', { conversationId: String(req.params.id) });
    return res.json({ success: true, conversation: conv });
  } catch (e) {
    return res.status(e.status || 500).json({ success: false, message: e.message || 'Server Error' });
  }
});

module.exports = router;
