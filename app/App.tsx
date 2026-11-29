import React, { useState, useEffect, useCallback, useRef } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Activity, Plus, Smartphone, Shield, AlertTriangle, Settings, Eye, EyeOff, MessageSquare } from 'lucide-react';
import { MonitorTask, LogEntry, AddTaskFormData, Product, PriceChange, NotificationTemplates } from './types';
import MonitorCard from './components/MonitorCard';
import AddMonitorDialog from './components/AddMonitorDialog';
import SettingsDialog from './components/SettingsDialog';
import DirectMessageDialog from './components/DirectMessageDialog';
import ActivityLog from './components/ActivityLog';
import { fetchUrlContent } from './services/proxyService';
import { extractProductsFromHtml } from './services/geminiService';

const DEFAULT_TEMPLATES: NotificationTemplates = {
  title: "Change Detected: {taskName}",
  addedHeader: "**Added ({count}):**",
  removedHeader: "**Removed ({count}):**",
  priceChangedHeader: "**Price Changes ({count}):**",
  addedItem: "• {name} - **{price}**",
  removedItem: "• {name}",
  priceChangedItem: "• {name}: {oldPrice} ➜ **{newPrice}**"
};

const App: React.FC = () => {
  // --- State ---
  const [tasks, setTasks] = useState<MonitorTask[]>(() => {
    try {
      const saved = localStorage.getItem('sentry_tasks');
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      // Sanitize loaded tasks to ensure they have required array fields
      return Array.isArray(parsed) ? parsed.map((t: any) => ({
        ...t,
        lastProducts: Array.isArray(t.lastProducts) ? t.lastProducts : [],
        latestChanges: t.latestChanges || undefined
      })) : [];
    } catch (e) {
      console.error("Failed to load tasks:", e);
      return [];
    }
  });

  const [logs, setLogs] = useState<LogEntry[]>(() => {
    try {
      const saved = localStorage.getItem('sentry_logs');
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      console.error("Failed to load logs:", e);
      return [];
    }
  });

  const [webhookUrl, setWebhookUrl] = useState<string>(() => {
    return localStorage.getItem('sentry_webhook') || '';
  });

  const [templates, setTemplates] = useState<NotificationTemplates>(() => {
    try {
      const saved = localStorage.getItem('sentry_templates');
      return saved ? { ...DEFAULT_TEMPLATES, ...JSON.parse(saved) } : DEFAULT_TEMPLATES;
    } catch (e) {
      return DEFAULT_TEMPLATES;
    }
  });

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isDMDialogOpen, setIsDMDialogOpen] = useState(false);
  
  // Safe Notification permission init
  const [permission, setPermission] = useState<NotificationPermission>(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission;
    }
    return 'default';
  });
  
  // Wake Lock State
  const [wakeLockActive, setWakeLockActive] = useState(false); 
  const wakeLockRef = useRef<any>(null);

  // --- Persistence ---
  useEffect(() => {
    localStorage.setItem('sentry_tasks', JSON.stringify(tasks));
  }, [tasks]);

  useEffect(() => {
    localStorage.setItem('sentry_logs', JSON.stringify(logs.slice(0, 50))); // Keep last 50
  }, [logs]);

  useEffect(() => {
    localStorage.setItem('sentry_webhook', webhookUrl);
  }, [webhookUrl]);

  useEffect(() => {
    localStorage.setItem('sentry_templates', JSON.stringify(templates));
  }, [templates]);

  // --- Wake Lock Logic ---
  const requestWakeLock = async () => {
    // 1. Check Secure Context
    if (!window.isSecureContext) {
      alert("Keep Awake requires a Secure Context (HTTPS or Localhost).\n\nIf you are running on a local IP (e.g. 192.168.x.x), browsers block this feature.\n\nSolution: Use localhost via USB debugging, or deploy to a secure host (Vercel/Netlify).");
      setWakeLockActive(false);
      return;
    }

    // 2. Browser Support
    if (!('wakeLock' in navigator)) {
      alert("Keep Awake is not supported on this browser.");
      setWakeLockActive(false);
      return;
    }

    try {
      // @ts-ignore - Types might be missing
      const lock = await navigator.wakeLock.request('screen');
      wakeLockRef.current = lock;
      setWakeLockActive(true);

      lock.addEventListener('release', () => {
        console.log('Wake Lock released by system');
        wakeLockRef.current = null;
        setWakeLockActive(false);
      });

    } catch (err: any) {
      console.error(`${err.name}, ${err.message}`);
      
      let msg = `Failed to activate Keep Awake: ${err.message}`;
      if (err.name === 'NotAllowedError') {
        msg = "Keep Awake failed. Reasons might be:\n1. Battery Saver is ON.\n2. Permissions blocked.\n3. Tab is not visible.";
      }
      
      setWakeLockActive(false);
      alert(msg);
    }
  };

  const releaseWakeLock = async () => {
    if (wakeLockRef.current) {
      try {
        await wakeLockRef.current.release();
      } catch (err) {
        console.error("Release error", err);
      }
      wakeLockRef.current = null;
    }
    setWakeLockActive(false);
  };

  const toggleWakeLock = async () => {
    if (wakeLockActive) {
      await releaseWakeLock();
    } else {
      await requestWakeLock();
    }
  };

  // --- Helper: Format Strings ---
  const formatTemplate = (tpl: string, vars: Record<string, string | number>) => {
    return tpl.replace(/{(\w+)}/g, (match, key) => {
      return vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : match;
    });
  };

  // --- Logging Helper ---
  const addLog = useCallback((entry: Omit<LogEntry, 'id' | 'timestamp'>) => {
    const newLog: LogEntry = {
      ...entry,
      id: uuidv4(),
      timestamp: Date.now(),
    };
    setLogs(prev => [newLog, ...prev]);
  }, []);

  // --- Notification Helper ---
  const requestNotificationPermission = useCallback(async () => {
    if (!('Notification' in window)) return;
    const result = await Notification.requestPermission();
    setPermission(result);
  }, []);

  const sendNotification = useCallback((title: string, body: string) => {
    // 1. Browser Notification
    if (permission === 'granted') {
      new Notification(title, { body, icon: '/vite.svg' });
    }
  }, [permission]);

  const sendWebhookNotification = useCallback(async (title: string, body: string) => {
    // 2. Webhook Notification (Phone)
    if (!webhookUrl) return;
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: `**${title}**\n${body}`,
          username: "SiteSentry AI"
        })
      });
    } catch (e) {
      console.error("Failed to send webhook", e);
    }
  }, [webhookUrl]);

  const handleManualReport = useCallback(async (taskName: string, products: Product[]) => {
    if (!webhookUrl) {
      alert("Please configure a Discord Webhook URL in settings first.");
      return;
    }
    
    let body = `**${taskName} Report (${products.length} items)**\n`;
    products.forEach(p => {
      body += `- ${p.name} ${p.price ? `(${p.price})` : ''}\n`;
    });

    try {
      await sendWebhookNotification(`📋 Manual Report`, body);
      addLog({
        taskId: 'manual',
        taskName: taskName,
        message: `Sent manual report of ${products.length} items to Discord.`,
        type: 'success'
      });
      alert("Report sent to Discord!");
    } catch (e) {
      alert("Failed to send report.");
    }
  }, [webhookUrl, sendWebhookNotification, addLog]);

  const handleSendDM = useCallback(async (message: string) => {
    if (!webhookUrl) {
      alert("Please configure a Discord Webhook URL in settings first.");
      return;
    }
    try {
      await sendWebhookNotification("Direct Message", message);
      addLog({
        taskId: 'dm',
        taskName: 'Direct Message',
        message: 'Sent a direct message to Discord.',
        type: 'info'
      });
    } catch (e) {
      console.error(e);
      alert("Failed to send message.");
    }
  }, [webhookUrl, sendWebhookNotification, addLog]);

  const handleTestNotification = useCallback(async () => {
    if (!webhookUrl) return;
    try {
      await sendWebhookNotification("Test Notification", "This is a test message from SiteSentry AI. Your webhook is working!");
      alert("Test notification sent! Check your Discord.");
    } catch (e) {
      alert("Failed to send test notification.");
    }
  }, [webhookUrl, sendWebhookNotification]);

  const handleSaveSettings = (url: string, newTemplates: NotificationTemplates) => {
    setWebhookUrl(url);
    setTemplates(newTemplates);
  };

  // --- Task Logic ---
  const addTask = (data: AddTaskFormData) => {
    const newTask: MonitorTask = {
      id: uuidv4(),
      ...data,
      lastChecked: null,
      status: 'idle',
      lastProducts: [],
      enabled: true,
    };
    setTasks(prev => [...prev, newTask]);
    addLog({
      taskId: newTask.id,
      taskName: newTask.name,
      message: 'Monitor created successfully.',
      type: 'info'
    });
  };

  const deleteTask = (id: string) => {
    setTasks(prev => prev.filter(t => t.id !== id));
  };

  const toggleTask = (id: string) => {
    setTasks(prev => prev.map(t => 
      t.id === id ? { ...t, enabled: !t.enabled } : t
    ));
  };

  // --- The Core Check Logic ---
  const performCheck = useCallback(async (task: MonitorTask) => {
    // Update status to checking
    setTasks(prev => prev.map(t => t.id === task.id ? { ...t, status: 'checking', errorMessage: undefined } : t));

    try {
      // 1. Fetch
      const html = await fetchUrlContent(task.url);

      // 2. Extract with AI
      const currentProducts = await extractProductsFromHtml(html, task.url);

      // 3. Compare
      const safeLastProducts = task.lastProducts || [];
      const prevMap = new Map(safeLastProducts.map(p => [p.name, p]));
      const currMap = new Map(currentProducts.map(p => [p.name, p]));

      const added: Product[] = [];
      const removed: Product[] = [];
      const updated: PriceChange[] = [];

      // Detect Added & Price Changes
      for (const p of currentProducts) {
        if (!prevMap.has(p.name)) {
          added.push(p);
        } else {
          // Check for price difference
          const oldP = prevMap.get(p.name)!;
          if (oldP.price !== p.price && (oldP.price || p.price)) {
            updated.push({
              name: p.name,
              oldPrice: oldP.price || 'N/A',
              newPrice: p.price || 'N/A'
            });
          }
        }
      }

      // Detect Removed
      for (const p of safeLastProducts) {
        if (!currMap.has(p.name)) {
          removed.push(p);
        }
      }

      const hasChanges = added.length > 0 || removed.length > 0 || updated.length > 0;

      // 4. Update Task State
      setTasks(prev => prev.map(t => t.id === task.id ? {
        ...t,
        status: 'success',
        lastChecked: Date.now(),
        lastProducts: currentProducts,
        latestChanges: hasChanges ? {
          added,
          removed,
          updated,
          timestamp: Date.now()
        } : t.latestChanges
      } : t));

      // 5. Notify if changes
      if (hasChanges && task.lastChecked !== null) {
        // Construct Detailed Message using Templates
        let notificationBody = "";
        
        if (added.length > 0) {
          notificationBody += formatTemplate(templates.addedHeader, { count: added.length }) + "\n";
          notificationBody += added.slice(0, 10).map(p => formatTemplate(templates.addedItem, { 
            name: p.name, 
            price: p.price || 'N/A' 
          })).join("\n");
          if (added.length > 10) notificationBody += `\n...and ${added.length - 10} more`;
          notificationBody += "\n\n";
        }

        if (removed.length > 0) {
          notificationBody += formatTemplate(templates.removedHeader, { count: removed.length }) + "\n";
          notificationBody += removed.slice(0, 10).map(p => formatTemplate(templates.removedItem, { 
            name: p.name, 
            price: p.price || 'N/A' 
          })).join("\n");
          if (removed.length > 10) notificationBody += `\n...and ${removed.length - 10} more`;
          notificationBody += "\n\n";
        }

        if (updated.length > 0) {
          notificationBody += formatTemplate(templates.priceChangedHeader, { count: updated.length }) + "\n";
          notificationBody += updated.slice(0, 10).map(u => formatTemplate(templates.priceChangedItem, { 
            name: u.name, 
            oldPrice: u.oldPrice, 
            newPrice: u.newPrice 
          })).join("\n");
          if (updated.length > 10) notificationBody += `\n...and ${updated.length - 10} more`;
          notificationBody += "\n\n";
        }

        const title = formatTemplate(templates.title, { taskName: task.name });

        // Browser notification (Simplified)
        sendNotification(title, `${added.length} added, ${removed.length} removed, ${updated.length} price updates.`);
        
        // Phone/Webhook notification (Detailed)
        sendWebhookNotification(title, notificationBody);

        addLog({
          taskId: task.id,
          taskName: task.name,
          message: `Changes detected: ${added.length} added, ${removed.length} removed, ${updated.length} prices updated.`,
          type: 'success',
          changes: { added, removed, updated }
        });
      } else if (task.lastChecked === null) {
         // First run, just log info
         addLog({
          taskId: task.id,
          taskName: task.name,
          message: `Initial scan completed. Found ${currentProducts.length} items.`,
          type: 'info'
        });
      }

    } catch (error: any) {
      setTasks(prev => prev.map(t => t.id === task.id ? {
        ...t,
        status: 'error',
        errorMessage: error.message || 'Unknown error occurred'
      } : t));
      
      addLog({
        taskId: task.id,
        taskName: task.name,
        message: `Check failed: ${error.message}`,
        type: 'error'
      });
    }
  }, [addLog, sendNotification, sendWebhookNotification, templates]);

  // --- Loop Effect ---
  useEffect(() => {
    const intervalId = setInterval(() => {
      const now = Date.now();
      
      tasks.forEach(task => {
        if (!task.enabled || task.status === 'checking') return;

        // Check if it's time to run
        const shouldRun = !task.lastChecked || (now - task.lastChecked) > (task.intervalMinutes * 60 * 1000);
        
        if (shouldRun) {
          performCheck(task);
        }
      });
    }, 10000); // Check schedule every 10 seconds

    return () => clearInterval(intervalId);
  }, [tasks, performCheck]);


  return (
    <div className="min-h-screen bg-slate-950 text-slate-200">
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-950/80 backdrop-blur-md sticky top-0 z-40">
        <div className="max-w-6xl mx-auto px-4 py-4 flex justify-between items-center">
          <div className="flex items-center gap-3">
            <div className="bg-blue-600 p-2 rounded-lg">
              <Shield className="w-8 h-8 text-white" />
            </div>
            <div>
              <h1 className="text-3xl font-bold text-white tracking-tight hidden md:block">SiteSentry AI</h1>
              <h1 className="text-xl font-bold text-white tracking-tight md:hidden">SiteSentry</h1>
              <p className="text-base text-slate-400 hidden md:block">Intelligent E-commerce Monitor</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={toggleWakeLock}
              className={`p-3 rounded-lg border transition-all flex items-center gap-2 ${wakeLockActive 
                ? 'bg-amber-500/10 border-amber-500/50 text-amber-400' 
                : 'border-transparent text-slate-400 hover:text-white'}`}
              title={wakeLockActive ? "Screen Wake Lock Active (Phone won't sleep)" : "Enable Wake Lock to keep phone running"}
            >
              {wakeLockActive ? <Eye className="w-5 h-5" /> : <EyeOff className="w-5 h-5" />}
              <span className="text-sm font-semibold hidden md:inline">{wakeLockActive ? "Always On" : "Sleep Mode"}</span>
            </button>
            
            <button
              onClick={() => setIsDMDialogOpen(true)}
              className="p-3 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
              title="Send Discord Message"
            >
              <MessageSquare className="w-6 h-6" />
            </button>

            <button
              onClick={() => setIsSettingsOpen(true)}
              className="p-3 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
              title="Settings"
            >
              <Settings className="w-6 h-6" />
            </button>
            <button
              onClick={() => setIsDialogOpen(true)}
              className="flex items-center gap-2 bg-blue-600 hover:bg-blue-500 text-white px-3 py-2 md:px-5 md:py-3 rounded-xl font-semibold text-sm md:text-lg transition-all shadow-lg shadow-blue-900/20"
            >
              <Plus className="w-5 h-5" />
              <span className="hidden md:inline">Add Monitor</span>
              <span className="md:hidden">Add</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-6xl mx-auto px-4 py-8 grid grid-cols-1 lg:grid-cols-3 gap-8">
        
        {/* Left Column: Task List */}
        <div className="lg:col-span-2 space-y-6">
          <div className="flex justify-between items-end">
             <h2 className="text-2xl font-bold text-white flex items-center gap-2">
               <Activity className="w-6 h-6 text-blue-400" />
               Active Monitors
             </h2>
             
             {permission === 'default' && (
               <button 
                 onClick={requestNotificationPermission}
                 className="text-sm flex items-center gap-1 text-amber-400 hover:text-amber-300 transition-colors"
               >
                 <AlertTriangle className="w-4 h-4" />
                 Enable Notifications
               </button>
             )}
          </div>

          {tasks.length === 0 ? (
            <div className="border border-dashed border-slate-800 rounded-xl p-12 text-center bg-slate-900/30">
              <div className="w-20 h-20 bg-slate-800 rounded-full flex items-center justify-center mx-auto mb-6 text-slate-500">
                <Smartphone className="w-10 h-10" />
              </div>
              <h3 className="text-2xl font-semibold text-white mb-2">No monitors active</h3>
              <p className="text-slate-500 mb-8 max-w-sm mx-auto text-lg">
                Add a website URL to start tracking product changes. We'll notify you when new items appear.
              </p>
              <button
                onClick={() => setIsDialogOpen(true)}
                className="text-blue-400 hover:text-blue-300 font-semibold text-lg"
              >
                Create your first monitor &rarr;
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-6">
              {tasks.map(task => (
                <MonitorCard
                  key={task.id}
                  task={task}
                  onDelete={deleteTask}
                  onToggle={toggleTask}
                  onForceCheck={() => performCheck(task)}
                  onManualReport={handleManualReport}
                />
              ))}
            </div>
          )}
        </div>

        {/* Right Column: Activity Feed */}
        <div className="space-y-6">
          <h2 className="text-2xl font-bold text-white">Live Activity Log</h2>
          <div className="bg-slate-900 rounded-xl border border-slate-800 h-[calc(100vh-140px)] min-h-[600px] overflow-y-auto p-4 custom-scrollbar sticky top-24">
            <ActivityLog logs={logs} />
          </div>
        </div>
      </main>

      <AddMonitorDialog
        isOpen={isDialogOpen}
        onClose={() => setIsDialogOpen(false)}
        onAdd={addTask}
      />
      
      <SettingsDialog
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        webhookUrl={webhookUrl}
        templates={templates}
        onSave={handleSaveSettings}
        onTest={handleTestNotification}
      />

      <DirectMessageDialog
        isOpen={isDMDialogOpen}
        onClose={() => setIsDMDialogOpen(false)}
        onSend={handleSendDM}
      />
    </div>
  );
};

export default App;