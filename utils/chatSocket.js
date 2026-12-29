const { resolveSocketUser } = require('./chatAuth');
const chatSvc = require('../services/chatService');
const ChatConversation = require('../model/ChatConversation');

const adminSockets = new Set();

function initChatSocket(io) {
  io.on('connection', async (socket) => {
    try {
      const auth = socket.handshake.auth || {};
      const user = await resolveSocketUser(auth);
      const guestSessionId = chatSvc.guestSessionId(auth.guestSessionId);

      socket.data.user = user;
      socket.data.guestSessionId = guestSessionId;
      socket.data.role = user?.role === 'admin' ? 'admin' : user ? 'user' : 'guest';

      if (socket.data.role === 'admin') {
        adminSockets.add(socket.id);
        socket.join('admins');
        io.emit('chat:presence', { role: 'admin', online: adminSockets.size > 0 });
      } else if (user) {
        socket.join(`user:${user._id}`);
      } else if (guestSessionId) {
        socket.join(`guest:${guestSessionId}`);
      }

      socket.emit('chat:connected', {
        role: socket.data.role,
        supportOnline: adminSockets.size > 0
      });
    } catch (err) {
      console.error('chat socket auth failed:', err.message);
    }

    socket.on('chat:join', async (conversationId) => {
      try {
        if (!conversationId) return;
        const conv = await ChatConversation.findById(conversationId);
        if (!conv) return;
        if (!chatSvc.canAccess(conv, socket.data.user, socket.data.guestSessionId)) return;
        socket.join(String(conversationId));
      } catch (err) {
        console.error('chat:join failed:', err.message);
      }
    });

    socket.on('chat:typing', async (payload = {}) => {
      try {
        const conversationId = payload.conversationId;
        if (!conversationId) return;
        const conv = await ChatConversation.findById(conversationId);
        if (!conv) return;
        if (!chatSvc.canAccess(conv, socket.data.user, socket.data.guestSessionId)) return;
        socket.to(String(conversationId)).emit('chat:typing', {
          conversationId: String(conversationId),
          role: socket.data.role,
          typing: !!payload.typing
        });
      } catch (err) {
        console.error('chat:typing failed:', err.message);
      }
    });

    socket.on('chat:read', async (payload = {}) => {
      try {
        const conversationId = payload.conversationId || payload;
        if (!conversationId) return;
        await chatSvc.markRead(conversationId, socket.data.user, socket.data.guestSessionId);
        io.to(String(conversationId)).emit('chat:read', {
          conversationId: String(conversationId),
          role: socket.data.role
        });
      } catch (err) {
        console.error('chat:read failed:', err.message);
      }
    });

    socket.on('disconnect', () => {
      if (adminSockets.has(socket.id)) {
        adminSockets.delete(socket.id);
        io.emit('chat:presence', { role: 'admin', online: adminSockets.size > 0 });
      }
    });
  });
}

function supportOnline() {
  return adminSockets.size > 0;
}

module.exports = { initChatSocket, supportOnline };
