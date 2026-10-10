export type JobStatus =
  | 'pending'
  | 'claimed'
  | 'printing'
  | 'printed'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'delayed';

export type PrinterStatus = 'online' | 'offline' | 'paused';

export type MemberStatus =
  | 'pending_approval'
  | 'active'
  | 'rejected'
  | 'removed';

export type LayoutType = '1-on-1' | '2-on-1' | '3-on-1' | '4-on-1';

export type PrintQuality = 'draft' | 'normal' | 'high';

export interface SlotCrop {
  x: number; // Normalized coordinate 0.0 - 1.0
  y: number; // Normalized coordinate 0.0 - 1.0
  width: number; // Normalized width 0.0 - 1.0
  height: number; // Normalized height 0.0 - 1.0
  rotation: number; // 0, 90, 180, 270
  zoom: number; // Minimum 1.0
}

export interface ManifestSlot {
  slotIndex: number;
  fileIndex: number;
  crop: SlotCrop;
}

export interface ManifestFile {
  fileIndex: number;
  originalName: string;
  mimeType: string;
  cipherSizeBytes: number;
  plainSizeBytes: number;
  sha256Hex: string;
}

export interface ManifestPrintOptions {
  layout: LayoutType;
  copies: number; // 1 to 5
  color: boolean;
  quality: PrintQuality;
  includeNameStamp: boolean;
}

export interface PrintJobManifest {
  schemaVersion: number;
  jobId: string;
  printerId: string;
  timestamp: number;
  options: ManifestPrintOptions;
  slots: ManifestSlot[];
  files: ManifestFile[];
}

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  phone?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PrinterRecord {
  id: string;
  ownerId: string;
  name: string;
  model: string;
  publicKey: string;
  keyFingerprint: string;
  keyVersion: number;
  status: PrinterStatus;
  daemonVersion?: string;
  supportedSchemas: number[];
  capabilities: {
    color: boolean;
    duplex: boolean;
    paperSizes: string[];
  };
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PrinterMemberRecord {
  id: string;
  printerId: string;
  userId: string;
  status: MemberStatus;
  pinnedKeyFingerprint: string;
  requestedAt: string;
  approvedAt?: string | null;
  approvedBy?: string | null;
}

export interface PrintJobRecord {
  id: string;
  printerId: string;
  userId: string;
  ownerSnapshotName: string;
  ownerSnapshotPhone?: string | null;
  schemaVersion: number;
  keyVersion: number;
  status: JobStatus;
  leaseExpiresAt?: string | null;
  claimedAt?: string | null;
  wrappedJobKey: string;
  manifestStoragePath: string;
  fileStoragePaths: string[];
  fileCount: number;
  totalCipherBytes: number;
  errorCode?: string | null;
  errorMessage?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  endpoint: string;
  keys: PushSubscriptionKeys;
  createdAt: string;
  updatedAt: string;
}

export type HardwareEventType =
  | 'paper_jam'
  | 'out_of_paper'
  | 'door_open'
  | 'offline'
  | 'resumed'
  | 'low_ink';

export type EventSeverity = 'info' | 'warning' | 'error';

export interface PrinterHardwareEvent {
  id: string;
  printerId: string;
  eventType: HardwareEventType;
  severity: EventSeverity;
  message: string;
  createdAt: string;
}

export interface WebPushPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  data?: {
    jobId?: string;
    printerId?: string;
    url?: string;
  };
}
