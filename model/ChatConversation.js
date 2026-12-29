const mongoose = require('mongoose');

const chatConversationSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'users',
      default: null,
      index: true
    },
    admin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'users',
      default: null
    },
    isGuest: {
      type: Boolean,
      default: false,
      index: true
    },
    guestSessionId: {
      type: String,
      default: null,
      index: true,
      maxlength: 120
    },
    guestName: {
      type: String,
      default: null,
      maxlength: 80
    },
    guestEmail: {
      type: String,
      default: null,
      maxlength: 120
    },
    status: {
      type: String,
      enum: ['open', 'pending', 'resolved', 'closed'],
      default: 'open',
      index: true
    },
    orderRef: {
      type: String,
      default: null,
      maxlength: 100
    },
    lastMessageText: {
      type: String,
      default: '',
      maxlength: 500
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
      index: true
    },
    lastMessageBy: {
      type: String,
      enum: ['user', 'guest', 'admin', null],
      default: null
    },
    unreadByCustomer: {
      type: Number,
      default: 0,
      min: 0
    },
    unreadByAdmin: {
      type: Number,
      default: 0,
      min: 0
    },
    messageSeq: {
      type: Number,
      default: 0
    }
  },
  { timestamps: true }
);

chatConversationSchema.index({ customer: 1, status: 1 });
chatConversationSchema.index({ guestSessionId: 1, isGuest: 1 });
chatConversationSchema.index({ status: 1, lastMessageAt: -1 });

module.exports = mongoose.model('ChatConversation', chatConversationSchema);
