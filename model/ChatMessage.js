const mongoose = require('mongoose');

const chatMessageSchema = new mongoose.Schema(
  {
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ChatConversation',
      required: true,
      index: true
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'users',
      default: null
    },
    senderRole: {
      type: String,
      enum: ['user', 'guest', 'admin'],
      required: true
    },
    senderName: {
      type: String,
      default: '',
      maxlength: 80
    },
    message: {
      type: String,
      default: '',
      maxlength: 4000
    },
    messageType: {
      type: String,
      enum: ['text', 'image', 'system'],
      default: 'text'
    },
    imageUrl: {
      type: String,
      default: null
    },
    orderRef: {
      type: String,
      default: null,
      maxlength: 100
    },
    clientId: {
      type: String,
      default: null,
      maxlength: 100,
      index: true
    },
    seq: {
      type: Number,
      required: true
    },
    readBy: {
      type: [
        {
          type: String,
          maxlength: 80
        }
      ],
      default: []
    }
  },
  { timestamps: true }
);

chatMessageSchema.index({ conversation: 1, seq: 1 }, { unique: true });
chatMessageSchema.index({ conversation: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });

module.exports = mongoose.model('ChatMessage', chatMessageSchema);
