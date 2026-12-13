import React, { useState, useMemo } from 'react';
import { MonitorTask, Product } from '../types';
import { Trash2, RefreshCw, ExternalLink, Clock, AlertCircle, CheckCircle, ChevronDown, ChevronUp, ShoppingBag, XCircle, Search, Send, CheckSquare, Square, TrendingUp } from 'lucide-react';

interface MonitorCardProps {
  task: MonitorTask;
  onDelete: (id: string) => void;
  onToggle: (id: string) => void;
  onForceCheck: (id: string) => void;
  onManualReport: (taskName: string, products: Product[]) => void;
}

const MonitorCard: React.FC<MonitorCardProps> = ({ task, onDelete, onToggle, onForceCheck, onManualReport }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [isSending, setIsSending] = useState(false);
  
  const isChecking = task.status === 'checking';
  const safeProducts = task.lastProducts || [];

  const formatTime = (ts: number | null) => {
    if (!ts) return 'Never';
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const hasChanges = task.latestChanges && (
    task.latestChanges.added.length > 0 || 
    task.latestChanges.removed.length > 0 || 
    (task.latestChanges.updated && task.latestChanges.updated.length > 0)
  );

  // --- Filtering Logic (Name only) ---
  const filteredProducts = useMemo(() => {
    if (!filterText) return safeProducts;
    const lowerFilter = filterText.toLowerCase();
    return safeProducts.filter(p => 
      p.name.toLowerCase().includes(lowerFilter)
    );
  }, [safeProducts, filterText]);

  // --- Selection Logic ---
  const toggleSelection = (productName: string) => {
    const newSet = new Set(selectedItems);
    if (newSet.has(productName)) {
      newSet.delete(productName);
    } else {
      newSet.add(productName);
    }
    setSelectedItems(newSet);
  };

  const toggleSelectAll = () => {
    // If all currently filtered items are selected, deselect them. Otherwise select all filtered.
    const allFilteredSelected = filteredProducts.length > 0 && filteredProducts.every(p => selectedItems.has(p.name));
    
    if (allFilteredSelected) {
      setSelectedItems(new Set());
    } else {
      const newSet = new Set<string>();
      filteredProducts.forEach(p => newSet.add(p.name));
      setSelectedItems(newSet);
    }
  };

  const handleSendToDiscord = async (e: React.MouseEvent) => {
    e.stopPropagation();
    
    // Logic: If specific items are checked, send those. 
    // If NO items are checked, but a filter is active (or even if not), send the visible list.
    let itemsToSend: Product[] = [];
    
    if (selectedItems.size > 0) {
      // Send only checked items that are also in the current view
      itemsToSend = filteredProducts.filter(p => selectedItems.has(p.name));
    } else {
      // Send all visible items
      itemsToSend = filteredProducts;
    }

    if (itemsToSend.length === 0) {
      alert("No products found to send.");
      return;
    }

    // Confirmation if sending bulk without explicit selection
    if (selectedItems.size === 0 && filteredProducts.length > 5) {
       if (!confirm(`Send all ${itemsToSend.length} visible items to Discord?`)) {
         return;
       }
    }
    
    setIsSending(true);
    await onManualReport(task.name, itemsToSend);
    setIsSending(false);
  };

  return (
    <div className={`relative overflow-hidden rounded-2xl border ${task.enabled ? 'border-slate-700 bg-slate-800/50' : 'border-slate-800 bg-slate-900/50 opacity-75'} transition-all hover:border-slate-600 shadow-sm`}>
      {isChecking && (
        <div className="absolute top-0 left-0 w-full h-1.5 bg-blue-500/20">
          <div className="h-full bg-blue-500 animate-progress origin-left"></div>
        </div>
      )}
      
      <div className="p-6">
        <div className="flex justify-between items-start mb-6">
          <div className="flex-1 mr-4">
            <div className="flex items-center gap-3">
              <h3 className="font-bold text-2xl text-white tracking-tight">{task.name}</h3>
              {task.status === 'error' && <AlertCircle className="w-6 h-6 text-red-400" />}
              {task.status === 'success' && <CheckCircle className="w-6 h-6 text-green-400" />}
            </div>
            <a 
              href={task.url} 
              target="_blank" 
              rel="noreferrer" 
              className="text-base text-slate-400 hover:text-blue-400 flex items-center gap-2 mt-2 truncate w-full"
            >
              <ExternalLink className="w-4 h-4" />
              <span className="truncate">{task.url}</span>
            </a>
          </div>
          
          <div className="flex items-center gap-3">
             <label className="relative inline-flex items-center cursor-pointer scale-110">
              <input 
                type="checkbox" 
                checked={task.enabled} 
                onChange={() => onToggle(task.id)} 
                className="sr-only peer" 
              />
              <div className="w-11 h-6 bg-slate-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-between mt-8">
          <div className="flex items-center gap-6 text-base text-slate-400">
            <div className="flex items-center gap-2 bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700">
              <Clock className="w-4 h-4" />
              <span>{task.intervalMinutes}m interval</span>
            </div>
            <div>
              Checked: <span className="text-slate-200 font-medium">{formatTime(task.lastChecked)}</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => onForceCheck(task.id)}
              disabled={isChecking}
              className={`p-3 rounded-xl hover:bg-slate-700 transition-colors ${isChecking ? 'text-blue-400 animate-spin' : 'text-slate-300'}`}
              title="Force Check Now"
            >
              <RefreshCw className="w-6 h-6" />
            </button>
            <button
              onClick={() => onDelete(task.id)}
              className="p-3 rounded-xl hover:bg-red-900/30 text-slate-400 hover:text-red-400 transition-colors"
              title="Delete Monitor"
            >
              <Trash2 className="w-6 h-6" />
            </button>
          </div>
        </div>
        
        {task.errorMessage && (
          <div className="mt-4 text-base text-red-400 bg-red-900/10 p-3 rounded-xl border border-red-900/30 flex items-center gap-2">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            {task.errorMessage}
          </div>
        )}

        <div className="mt-6 pt-5 border-t border-slate-700/50">
          <button 
            onClick={() => setIsExpanded(!isExpanded)}
            className="w-full flex justify-between items-center group"
          >
            <div className="flex items-center gap-3">
              <div className="bg-slate-700 text-slate-200 px-3 py-1 rounded-full font-mono font-bold text-sm">
                {safeProducts.length}
              </div>
              <span className="text-slate-300 text-lg font-medium group-hover:text-white transition-colors">Products Tracked</span>
              {hasChanges && (
                 <span className="ml-2 px-2 py-0.5 rounded text-xs font-bold bg-blue-900/50 text-blue-300 border border-blue-800">
                    CHANGES
                 </span>
              )}
            </div>
            {isExpanded ? <ChevronUp className="w-6 h-6 text-slate-400" /> : <ChevronDown className="w-6 h-6 text-slate-400" />}
          </button>

          {isExpanded && (
            <div className="mt-6 space-y-6 animate-fade-in">
              
              {/* Diff Section */}
              {hasChanges && task.latestChanges && (
                <div className="bg-slate-900/50 rounded-xl p-5 border border-slate-700">
                   <h4 className="text-sm uppercase tracking-wider text-slate-500 font-bold mb-4">Latest Changes</h4>
                   <div className="space-y-4">
                      {task.latestChanges.added.length > 0 && (
                        <div>
                          <div className="flex items-center gap-2 text-green-400 mb-2 font-bold text-lg">
                            <ShoppingBag className="w-5 h-5" /> Added ({task.latestChanges.added.length})
                          </div>
                          <ul className="space-y-2">
                            {task.latestChanges.added.map((p, i) => (
                              <li key={`added-${i}`} className="bg-green-900/10 border border-green-900/30 rounded-lg p-3 text-green-100 flex justify-between items-center text-lg">
                                <span>{p.name}</span>
                                <span className="font-mono text-base opacity-80">{p.price}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      
                      {task.latestChanges.removed.length > 0 && (
                        <div>
                           <div className="flex items-center gap-2 text-red-400 mb-2 font-bold text-lg">
                            <XCircle className="w-5 h-5" /> Removed ({task.latestChanges.removed.length})
                          </div>
                          <ul className="space-y-2">
                            {task.latestChanges.removed.map((p, i) => (
                              <li key={`removed-${i}`} className="bg-red-900/10 border border-red-900/30 rounded-lg p-3 text-red-200 flex justify-between items-center text-lg opacity-75">
                                <span className="line-through">{p.name}</span>
                                <span className="font-mono text-base opacity-60">{p.price}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {task.latestChanges.updated && task.latestChanges.updated.length > 0 && (
                        <div>
                           <div className="flex items-center gap-2 text-amber-400 mb-2 font-bold text-lg">
                            <TrendingUp className="w-5 h-5" /> Price Changes ({task.latestChanges.updated.length})
                          </div>
                          <ul className="space-y-2">
                            {task.latestChanges.updated.map((u, i) => (
                              <li key={`updated-${i}`} className="bg-amber-900/10 border border-amber-900/30 rounded-lg p-3 text-amber-200 flex justify-between items-center text-lg">
                                <span>{u.name}</span>
                                <div className="flex items-center gap-2 font-mono text-base">
                                  <span className="opacity-60 line-through">{u.oldPrice}</span>
                                  <span className="opacity-50">➜</span>
                                  <span className="text-amber-100 font-bold">{u.newPrice}</span>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                   </div>
                </div>
              )}

              {/* Toolbar: Search + Actions */}
              <div className="bg-slate-800/30 p-4 rounded-xl border border-slate-700/50">
                 <div className="flex flex-col md:flex-row gap-4 justify-between items-center">
                   <div className="relative w-full md:w-1/2">
                      <Search className="absolute left-3 top-2.5 w-5 h-5 text-slate-500" />
                      <input 
                         type="text" 
                         placeholder="Filter list (e.g. espagol)..." 
                         value={filterText}
                         onChange={(e) => setFilterText(e.target.value)}
                         className="w-full bg-slate-900 border border-slate-700 rounded-lg pl-10 pr-4 py-2.5 text-white focus:outline-none focus:border-blue-500 transition-all placeholder-slate-600"
                      />
                   </div>
                   
                   <div className="flex gap-2 w-full md:w-auto">
                      <button 
                         onClick={toggleSelectAll}
                         className="flex-1 md:flex-none flex items-center justify-center gap-2 px-4 py-2.5 bg-slate-700 hover:bg-slate-600 rounded-lg text-slate-200 transition-colors text-sm font-medium whitespace-nowrap"
                      >
                         {filteredProducts.length > 0 && filteredProducts.every(p => selectedItems.has(p.name)) ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                         Select All
                      </button>
                      <button 
                         onClick={handleSendToDiscord}
                         disabled={isSending || filteredProducts.length === 0}
                         className={`flex-1 md:flex-none flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-white text-sm font-bold shadow-lg transition-all whitespace-nowrap
                           ${isSending || filteredProducts.length === 0 ? 'bg-indigo-900/50 text-indigo-400 cursor-not-allowed' : 'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-900/20'}
                         `}
                      >
                         {isSending ? (
                           <>
                             <RefreshCw className="w-4 h-4 animate-spin" />
                             Sending...
                           </>
                         ) : (
                           <>
                             <Send className="w-4 h-4" />
                             Send to Discord
                           </>
                         )}
                      </button>
                   </div>
                 </div>
                 
                 <div className="mt-2 text-xs text-slate-500 px-1">
                   {selectedItems.size > 0 
                     ? `${selectedItems.size} items selected to send.` 
                     : `Sending will include all ${filteredProducts.length} visible items.`}
                 </div>
              </div>

              {/* Simple Flat List */}
              <div>
                <div className="flex justify-between items-center mb-4">
                  <h4 className="text-sm uppercase tracking-wider text-slate-500 font-bold">
                     Inventory ({filteredProducts.length})
                  </h4>
                  {filterText && <span className="text-xs text-blue-400">Filtered view</span>}
                </div>
                
                <div className="max-h-[500px] overflow-y-auto pr-2 custom-scrollbar">
                  {filteredProducts.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-10 text-slate-500">
                      <ShoppingBag className="w-12 h-12 mb-3 opacity-20" />
                      <p className="text-lg italic">No products found matching "{filterText}".</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                       {filteredProducts.map((p, i) => {
                          const isSelected = selectedItems.has(p.name);
                          return (
                           <div 
                             key={i} 
                             onClick={() => toggleSelection(p.name)}
                             className={`flex justify-between items-center py-3 px-4 rounded-xl cursor-pointer transition-all border group
                               ${isSelected 
                                 ? 'bg-blue-900/20 border-blue-500/50 shadow-md shadow-blue-900/10' 
                                 : 'bg-slate-800/30 border-transparent hover:bg-slate-800/60 hover:border-slate-700'
                               }`}
                           >
                             <div className="flex items-center gap-4 overflow-hidden flex-1">
                                <div className={`w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 transition-all 
                                  ${isSelected 
                                    ? 'bg-blue-500 border-blue-500' 
                                    : 'border-slate-600 group-hover:border-slate-500'
                                  }`}>
                                   {isSelected && <CheckSquare className="w-3.5 h-3.5 text-white" />}
                                </div>
                                <span className={`text-lg truncate ${isSelected ? 'text-blue-100 font-medium' : 'text-slate-300'}`}>
                                  {p.name}
                                </span>
                             </div>
                             <span className="text-slate-400 font-mono text-base whitespace-nowrap ml-4 bg-slate-900/50 px-2 py-1 rounded">
                               {p.price || 'N/A'}
                             </span>
                           </div>
                          );
                       })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default MonitorCard;