import React from 'react';
import { LogEntry } from '../types';
import { ShoppingBag, AlertTriangle, CheckCircle, Info, TrendingUp, XCircle } from 'lucide-react';

interface ActivityLogProps {
  logs: LogEntry[];
}

const ActivityLog: React.FC<ActivityLogProps> = ({ logs }) => {
  if (logs.length === 0) {
    return (
      <div className="text-center py-10 text-slate-500 text-sm">
        No activity recorded yet.
      </div>
    );
  }

  const getIcon = (type: LogEntry['type']) => {
    switch (type) {
      case 'success': return <CheckCircle className="w-4 h-4 text-green-400" />;
      case 'warning': return <AlertTriangle className="w-4 h-4 text-amber-400" />;
      case 'error': return <AlertTriangle className="w-4 h-4 text-red-400" />;
      default: return <Info className="w-4 h-4 text-blue-400" />;
    }
  };

  return (
    <div className="space-y-4">
      {logs.map((log) => (
        <div key={log.id} className="bg-slate-800/50 border border-slate-700/50 rounded-lg p-4 text-sm animate-fade-in">
          <div className="flex items-start gap-3">
            <div className="mt-1 flex-shrink-0">{getIcon(log.type)}</div>
            <div className="flex-1">
              <div className="flex justify-between items-start">
                <span className="font-medium text-slate-200">{log.taskName}</span>
                <span className="text-xs text-slate-500 whitespace-nowrap ml-2">
                  {new Date(log.timestamp).toLocaleTimeString()}
                </span>
              </div>
              <p className="text-slate-400 mt-1">{log.message}</p>
              
              {log.changes && (
                <div className="mt-3 space-y-2 bg-slate-900/50 p-3 rounded-md border border-slate-700/50">
                  {log.changes.added.length > 0 && (
                    <div>
                      <div className="text-xs font-bold text-green-400 mb-1 flex items-center gap-1">
                        <ShoppingBag className="w-3 h-3" /> Added Items
                      </div>
                      <ul className="text-xs text-slate-300 space-y-1">
                        {log.changes.added.map((item, idx) => (
                          <li key={`add-${idx}`} className="flex justify-between border-b border-dashed border-slate-700 pb-1 last:border-0">
                            <span className="truncate pr-2">{item.name}</span>
                            <span className="font-mono text-green-300">{item.price}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  
                  {log.changes.removed.length > 0 && (
                    <div>
                      <div className="text-xs font-bold text-red-400 mb-1 mt-2 flex items-center gap-1">
                        <XCircle className="w-3 h-3" /> Removed Items
                      </div>
                      <ul className="text-xs text-slate-400 space-y-1">
                        {log.changes.removed.map((item, idx) => (
                          <li key={`rem-${idx}`} className="flex justify-between">
                            <span className="truncate pr-2 line-through opacity-70">{item.name}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {log.changes.updated && log.changes.updated.length > 0 && (
                    <div>
                      <div className="text-xs font-bold text-amber-400 mb-1 mt-2 flex items-center gap-1">
                         <TrendingUp className="w-3 h-3" /> Price Changes
                      </div>
                      <ul className="text-xs text-slate-300 space-y-1">
                        {log.changes.updated.map((item, idx) => (
                          <li key={`upd-${idx}`} className="flex justify-between items-center border-b border-dashed border-slate-700 pb-1 last:border-0">
                            <span className="truncate pr-2">{item.name}</span>
                            <div className="font-mono flex items-center gap-1">
                              <span className="opacity-50 line-through text-[10px]">{item.oldPrice}</span>
                              <span className="text-[10px]">➜</span>
                              <span className="text-amber-300">{item.newPrice}</span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};

export default ActivityLog;