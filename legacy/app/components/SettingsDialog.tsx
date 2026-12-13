import React, { useState, useEffect } from 'react';
import { X, Bell, Save, Zap, MessageSquare, ChevronDown, ChevronUp, Smartphone } from 'lucide-react';
import { NotificationTemplates } from '../types';

interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  webhookUrl: string;
  templates?: NotificationTemplates;
  onSave: (url: string, templates: NotificationTemplates) => void;
  onTest?: () => void;
}

const DEFAULT_TEMPLATES: NotificationTemplates = {
  title: "Change Detected: {taskName}",
  addedHeader: "**Added ({count}):**",
  removedHeader: "**Removed ({count}):**",
  priceChangedHeader: "**Price Changes ({count}):**",
  addedItem: "• {name} - **{price}**",
  removedItem: "• {name}",
  priceChangedItem: "• {name}: {oldPrice} ➜ **{newPrice}**"
};

const SettingsDialog: React.FC<SettingsDialogProps> = ({ isOpen, onClose, webhookUrl, templates, onSave, onTest }) => {
  const [url, setUrl] = useState(webhookUrl);
  const [localTemplates, setLocalTemplates] = useState<NotificationTemplates>(templates || DEFAULT_TEMPLATES);
  const [showTemplates, setShowTemplates] = useState(false);

  useEffect(() => {
    setUrl(webhookUrl);
    if (templates) setLocalTemplates(templates);
  }, [webhookUrl, templates, isOpen]);

  if (!isOpen) return null;

  const handleTemplateChange = (key: keyof NotificationTemplates, value: string) => {
    setLocalTemplates(prev => ({ ...prev, [key]: value }));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
      <div className="bg-slate-800 border border-slate-700 rounded-2xl w-full max-w-lg shadow-2xl p-6 flex flex-col max-h-[90vh]">
        <div className="flex justify-between items-center mb-6 flex-shrink-0">
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Bell className="w-5 h-5 text-blue-400" />
            Notification Settings
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto pr-2 custom-scrollbar">
          <div className="bg-blue-900/20 border border-blue-900/50 p-4 rounded-xl">
            <div className="flex items-center gap-2 mb-2 text-blue-300 font-semibold">
              <Smartphone className="w-4 h-4" />
              Phone Notifications
            </div>
            <p className="text-sm text-slate-400 mb-3">
              To receive instant alerts on your phone:
              <ol className="list-decimal ml-4 mt-1 space-y-1">
                <li>Install the <strong>Discord</strong> app on your phone.</li>
                <li>Create a Discord Server (free) and go to Channel Settings {'>'} Integrations {'>'} Webhooks.</li>
                <li>Copy the Webhook URL and paste it below.</li>
              </ol>
            </p>
            <label className="block text-xs font-bold uppercase text-slate-500 mb-1">Discord Webhook URL</label>
            <input
              type="url"
              placeholder="https://discord.com/api/webhooks/..."
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-4 py-3 text-white focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all text-sm"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>

          <div className="border-t border-slate-700/50 pt-4">
            <button 
              onClick={() => setShowTemplates(!showTemplates)}
              className="flex items-center justify-between w-full text-left text-slate-300 hover:text-white group"
            >
              <div className="flex items-center gap-2 font-medium">
                <MessageSquare className="w-4 h-4 text-blue-400" />
                Customize Message Format
              </div>
              {showTemplates ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            
            {showTemplates && (
              <div className="mt-4 space-y-4 animate-fade-in pl-1">
                <div>
                  <label className="block text-xs font-semibold text-slate-400 mb-1">Notification Title</label>
                  <input
                    type="text"
                    className="w-full bg-slate-900/50 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                    value={localTemplates.title}
                    onChange={(e) => handleTemplateChange('title', e.target.value)}
                  />
                  <p className="text-[10px] text-slate-500 mt-1">Var: {`{taskName}`}</p>
                </div>

                <div className="grid grid-cols-1 gap-3">
                   <div>
                      <label className="block text-xs font-semibold text-green-400 mb-1">Added Items Header</label>
                      <input
                        type="text"
                        className="w-full bg-slate-900/50 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                        value={localTemplates.addedHeader}
                        onChange={(e) => handleTemplateChange('addedHeader', e.target.value)}
                      />
                   </div>
                   <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1">Added Item Format</label>
                      <input
                        type="text"
                        className="w-full bg-slate-900/50 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                        value={localTemplates.addedItem}
                        onChange={(e) => handleTemplateChange('addedItem', e.target.value)}
                      />
                      <p className="text-[10px] text-slate-500 mt-1">Vars: {`{name}, {price}`}</p>
                   </div>
                </div>

                <div className="grid grid-cols-1 gap-3 border-t border-slate-700/30 pt-3">
                   <div>
                      <label className="block text-xs font-semibold text-red-400 mb-1">Removed Items Header</label>
                      <input
                        type="text"
                        className="w-full bg-slate-900/50 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                        value={localTemplates.removedHeader}
                        onChange={(e) => handleTemplateChange('removedHeader', e.target.value)}
                      />
                   </div>
                   <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1">Removed Item Format</label>
                      <input
                        type="text"
                        className="w-full bg-slate-900/50 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                        value={localTemplates.removedItem}
                        onChange={(e) => handleTemplateChange('removedItem', e.target.value)}
                      />
                      <p className="text-[10px] text-slate-500 mt-1">Vars: {`{name}`}</p>
                   </div>
                </div>

                 <div className="grid grid-cols-1 gap-3 border-t border-slate-700/30 pt-3">
                   <div>
                      <label className="block text-xs font-semibold text-amber-400 mb-1">Price Change Header</label>
                      <input
                        type="text"
                        className="w-full bg-slate-900/50 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                        value={localTemplates.priceChangedHeader}
                        onChange={(e) => handleTemplateChange('priceChangedHeader', e.target.value)}
                      />
                   </div>
                   <div>
                      <label className="block text-xs font-semibold text-slate-400 mb-1">Price Change Item Format</label>
                      <input
                        type="text"
                        className="w-full bg-slate-900/50 border border-slate-700 rounded-md px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                        value={localTemplates.priceChangedItem}
                        onChange={(e) => handleTemplateChange('priceChangedItem', e.target.value)}
                      />
                      <p className="text-[10px] text-slate-500 mt-1">Vars: {`{name}, {oldPrice}, {newPrice}`}</p>
                   </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex gap-3 mt-6 pt-4 border-t border-slate-700">
          <button
            onClick={() => { onSave(url, localTemplates); onClose(); }}
            className="flex-1 bg-blue-600 hover:bg-blue-500 text-white font-medium py-2.5 rounded-lg transition-colors flex items-center justify-center gap-2"
          >
            <Save className="w-4 h-4" />
            Save Settings
          </button>
          
          {onTest && (
            <button
              onClick={onTest}
              className="px-4 bg-slate-700 hover:bg-slate-600 text-amber-400 font-medium py-2.5 rounded-lg transition-colors flex items-center justify-center gap-2"
              title="Send a test notification"
            >
              <Zap className="w-4 h-4" />
              Test
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default SettingsDialog;