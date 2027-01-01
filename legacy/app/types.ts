export interface Product {
  name: string;
  price?: string;
}

export interface PriceChange {
  name: string;
  oldPrice: string;
  newPrice: string;
}

export interface MonitorTask {
  id: string;
  url: string;
  name: string;
  intervalMinutes: number;
  lastChecked: number | null;
  status: 'idle' | 'checking' | 'error' | 'success';
  lastProducts: Product[];
  latestChanges?: {
    added: Product[];
    removed: Product[];
    updated: PriceChange[];
    timestamp: number;
  };
  errorMessage?: string;
  enabled: boolean;
}

export interface LogEntry {
  id: string;
  taskId: string;
  taskName: string;
  timestamp: number;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
  changes?: {
    added: Product[];
    removed: Product[];
    updated: PriceChange[];
  };
}

export interface AddTaskFormData {
  url: string;
  name: string;
  intervalMinutes: number;
}

export interface NotificationTemplates {
  title: string;
  addedHeader: string;
  removedHeader: string;
  priceChangedHeader: string;
  addedItem: string;
  removedItem: string;
  priceChangedItem: string;
}