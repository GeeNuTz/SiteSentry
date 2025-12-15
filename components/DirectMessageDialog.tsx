import React, { useState } from 'react';
import { X, Send, MessageSquare } from 'lucide-react';

interface DirectMessageDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSend: (message: string) => Promise<void>;
}

const DirectMessageDialog: React.FC<DirectMessageDialogProps> = ({ isOpen, onClose, onSend }) => {
  const [message, setMessage] = useState('');
  const [isSending, setIsSending] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!message.trim()) return;
    
    setIsSending(true);
    await onSend(message);
    setIsSending(false);
    setMessage('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <div className="bg-slate-800 border border-slate-700 rounded-2xl w-full max-w-md shadow-2xl p-6">
        <div className="flex justify-between items-center mb-6">
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-blue-400" />
            Send Discord Message
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">Message Content</label>
            <textarea
              required
              rows={4}
              placeholder="Type your message here..."
              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-4 py-2 text-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all resize-none"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={isSending || !message.trim()}
              className={`w-full font-medium py-2.5 rounded-lg transition-colors shadow-lg flex items-center justify-center gap-2
                ${isSending || !message.trim() 
                  ? 'bg-slate-700 text-slate-400 cursor-not-allowed' 
                  : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-900/20'}`}
            >
              {isSending ? 'Sending...' : (
                <>
                  <Send className="w-4 h-4" />
                  Send Now
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default DirectMessageDialog;