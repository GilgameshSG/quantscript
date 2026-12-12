// ── QuantScript — Worker Types ─────────────────────────────────────────────────
// Type definitions for the worker execution layer.
// Used by CF-DO (Durable Objects) and other consumers.

// ── Database Row Types ─────────────────────────────────────────────────────────

export interface ScriptRow {
  id: string;
  name: string;
  source: string;
  script_hash: string;
  created_at: number;
  updated_at: number;
}

export interface DeploymentRow {
  id: string;
  script_id: string;
  script_name?: string;
  symbol: string;
  timeframe: string;
  mode: 'PAPER' | 'LIVE' | 'DEMO' | 'BACKTEST';
  status: 'active' | 'retry' | 'paused' | 'stopped' | 'error';
  config_json: string | null;
  risk_config_json: string | null;
  initial_capital: number;
  account_id?: string;
  last_processed_bar_time: number | null;
  created_at: number;
  updated_at: number;
}

export interface OrderRow {
  order_id: number;
  run_id: string | null;
  deployment_id: string;
  bar_time: number | null;
  client_order_id: string | null;
  position_id: number | null;
  symbol: string | null;
  side: string | null;
  type: string | null;
  qty: number | null;
  price: number | null;
  filled_qty: number | null;
  avg_fill_price: number | null;
  sl: number | null;
  tp: number | null;
  status: string | null;
  payload_json: string | null;
  created_at: number;
}

export interface FillRow {
  deal_id: number;
  order_id: number | null;
  deployment_id: string;
  bar_time: number | null;
  symbol: string | null;
  side: string | null;
  qty: number | null;
  price: number | null;
  fee: number | null;
  pnl: number | null;
  entry_type: string | null;
  position_id: number | null;
  payload_json: string | null;
  created_at: number;
}

export interface PositionRow {
  position_id: number;
  deployment_id: string;
  symbol: string;
  side: string | null;
  qty: number;
  avg_price: number;
  sl: number | null;
  tp: number | null;
  unrealized_pnl: number;
  realized_pnl: number;
  margin: number;
  updated_at: number;
}

export interface EquitySnapshotRow {
  id: string;
  deployment_id: string;
  run_id: string | null;
  bar_time: number;
  cash: number;
  equity: number;
  open_pnl: number;
  realized_pnl: number;
  drawdown: number;
  margin_used: number;
  created_at: number;
}

export interface LogRow {
  id: string;
  run_id: string | null;
  deployment_id: string | null;
  bar_time: number | null;
  level: string | null;
  message: string | null;
  payload_json: string | null;
  created_at: number;
}

// ── Worker Input/Output Types ─────────────────────────────────────────────────

export interface Run1Result {
  deploymentId: string;
  symbol: string;
  timeframe: string;
  pendingBars: number;
  barsProcessed: number;
  ordersCreated: number;
  fillsCreated: number;
  position: {
    side: string;
    qty: number;
    avgPrice: number;
  } | null;
  equity: number;
  cash: number;
  snapshotId: string | null;
  success: boolean;
  error?: string;
  runId: string;
}

// ── WorkerDB Interface (async) ─────────────────────────────────────────────────
// Implemented by CF-DO's DOWorkerDB and other backends.
// All methods return Promises to support both sync and async implementations.

export interface WorkerDBInterface {
  // Scripts
  getScript(id: string): Promise<ScriptRow | undefined>;

  // Deployments
  getDeployment(id: string): Promise<DeploymentRow | undefined>;
  updateDeploymentLastProcessedBarTime(deploymentId: string, barTime: number): Promise<void>;
  updateDeploymentStatus(deploymentId: string, status: string): Promise<void>;

  // Orders
  insertOrder(order: {
    orderId: number; runId: string | null; deploymentId: string; barTime: number | null;
    clientOrderId?: string | null;
    positionId?: number | null;
    symbol?: string | null; side?: string | null;
    type?: string | null; qty?: number | null; price?: number | null;
    sl?: number | null; tp?: number | null;
    status?: string | null; payloadJson?: string | null;
  }): Promise<void>;

  // Equity Snapshots
  insertEquitySnapshot(snap: {
    deploymentId: string; runId: string | null; barTime: number;
    cash: number; equity: number; openPnl: number; realizedPnl: number; drawdown: number;
    marginUsed: number;
  }): Promise<string>;

}
