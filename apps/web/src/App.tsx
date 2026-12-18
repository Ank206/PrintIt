import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Image as ImageIcon, FileText, CheckCircle, Loader2, AlertTriangle, ShieldAlert } from 'lucide-react';
import { LayoutType, PrintQuality, LAYOUT_DEFINITIONS } from '@printit/shared';
import { bakeSlotImage } from './utils/imageBaker.js';
import { Header } from './components/Header.js';
import { A4PreviewSheet, SlotConfig } from './components/A4PreviewSheet.js';
import { LayoutSelectorBar } from './components/LayoutSelectorBar.js';
import { ControlsCard } from './components/ControlsCard.js';
import { DocumentsTab } from './components/DocumentsTab.js';
import { HistoryModal, UIJob } from './components/HistoryModal.js';
import { ProfileModal } from './components/ProfileModal.js';
import { JoinPrinterModal, JoinedPrinter } from './components/JoinPrinterModal.js';
import { FinalPreviewModal } from './components/FinalPreviewModal.js';
import { LoginScreen } from './components/LoginScreen.js';
import { OnboardingScreen } from './components/OnboardingScreen.js';
import { ToastNotification, ToastItem } from './components/ToastNotification.js';
import { realtimeService } from './services/realtime.js';
import {
  isSupabaseConfigured,
  isUserEmailConfirmed,
  getCurrentSession,
  onAuthChange,
  fetchUserProfile,
  upsertUserProfile,
  signOutUser,
  fetchPrinters,
  fetchUserJobs,
  submitRealPrintJob,
  cancelRealPrintJob,
} from './services/supabaseClient.js';
import {
  saveExpectedFingerprint,
  verifyPrinterKeyForDevice,
} from './utils/keyPinning.js';
import { safeRandomUUID } from './utils/uuid.js';

export const App: React.FC = () => {
  // Theme state: dark / light with localStorage persistence
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('printit-theme') as 'dark' | 'light') || 'dark';
  });

  // Secure context detection (W3C window.isSecureContext)
  const isSecure = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : true;
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('printit-theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Screen flow navigation: 'main' (workspace), 'auth' (login), 'onboarding' (profile setup)
  const [currentScreen, setCurrentScreen] = useState<'main' | 'auth' | 'onboarding'>(
    isSupabaseConfigured ? 'auth' : 'main'
  );
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const isPasswordRecoveryRef = useRef(false);
  const approvedPairingFingerprintsRef = useRef<Map<string, string>>(new Map());

  // Modals state
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isPrintersOpen, setIsPrintersOpen] = useState(false);
  const [isFinalPreviewOpen, setIsFinalPreviewOpen] = useState(false);

  // App navigation inside main workspace
  const [activeTab, setActiveTab] = useState<'photos' | 'documents'>('photos');

  // Photo layout state
  const [currentLayout, setCurrentLayout] = useState<LayoutType>('4-on-1');
  const [photos, setPhotos] = useState<(File | null)[]>([null, null, null, null]);
  const [photoPreviews, setPhotoPreviews] = useState<(string | null)[]>([null, null, null, null]);
  const [slotConfigs, setSlotConfigs] = useState<SlotConfig[]>([
    { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
    { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
    { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
    { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
  ]);

  // Lock body scroll on mobile and desktop when any modal is open
  useEffect(() => {
    const isAnyModalOpen =
      isHistoryOpen || isProfileOpen || isPrintersOpen || isFinalPreviewOpen;
    document.body.classList.toggle('modal-open', isAnyModalOpen);
    return () => {
      document.body.classList.remove('modal-open');
    };
  }, [isHistoryOpen, isProfileOpen, isPrintersOpen, isFinalPreviewOpen]);

  // Document state
  const [documentFile, setDocumentFile] = useState<File | null>(null);

  // Print controls state (matches wireframe)
  const [copies, setCopies] = useState<number>(1);
  const [color, setColor] = useState<boolean>(true);
  const [quality, setQuality] = useState<PrintQuality>('normal');
  const [includeNameStamp, setIncludeNameStamp] = useState<boolean>(true);

  // Submission state
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // User profile state
  const [userProfile, setUserProfile] = useState(
    isSupabaseConfigured
      ? { username: '', displayName: '', phone: '', email: '' }
      : {
        username: 'anush_k',
        displayName: 'Anush Kapoor',
        phone: '+91 98765 43210',
        email: 'anush@example.com',
      }
  );

  // Printer & Membership state
  const [joinedPrinters, setJoinedPrinters] = useState<JoinedPrinter[]>(
    isSupabaseConfigured
      ? []
      : [
        {
          id: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
          name: 'Epson L380',
          isOnline: true,
          isOwner: true,
          joinCode: '5555-5555-5555-VHWK-9YCJ-9ENZ-T5G8',
          status: 'active',
          trustStatus: 'verified',
        },
        {
          id: 'a12b34cd-56ef-78gh-90ij-1234567890ab',
          name: 'Office LaserJet Pro',
          isOnline: false,
          isOwner: false,
          status: 'approved',
          trustStatus: 'verified',
        },
      ]
  );
  const [activePrinterId, setActivePrinterId] = useState<string>(
    isSupabaseConfigured ? '' : 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6'
  );

  const refreshRealPrinters = useCallback(async (userId: string | null) => {
    if (!isSupabaseConfigured || !userId) return;
    const dbPrinters = await fetchPrinters();
    const uniquePrinters: JoinedPrinter[] = [];
    const seenIds = new Set<string>();

    for (const p of dbPrinters) {
      if (seenIds.has(p.id)) continue;
      seenIds.add(p.id);

      // If this device just visually approved pairing for this printer, pin its expected fingerprint
      const approvedFp = approvedPairingFingerprintsRef.current.get(p.name);
      if (approvedFp) {
        saveExpectedFingerprint(userId, p.id, approvedFp);
        approvedPairingFingerprintsRef.current.delete(p.name);
      }

      const verifyRes = await verifyPrinterKeyForDevice(
        userId,
        p.id,
        p.public_key,
        p.key_fingerprint
      );

      uniquePrinters.push({
        id: p.id,
        name: p.name,
        isOnline: p.status === 'online',
        isOwner: p.owner_id === userId,
        fingerprint: p.key_fingerprint,
        publicKey: p.public_key,
        keyVersion: p.key_version,
        status: 'active',
        trustStatus: verifyRes.ok ? 'verified' : verifyRes.reason === 'unpinned_device' ? 'unpinned' : 'mismatch',
        trustMessage: verifyRes.ok ? undefined : verifyRes.message,
      });
    }

    setJoinedPrinters(uniquePrinters);
    if (uniquePrinters.length > 0) {
      setActivePrinterId((prev) =>
        uniquePrinters.some((u) => u.id === prev) ? prev : uniquePrinters[0].id
      );
    }
  }, []);

  // Auth lifecycle & profile bootstrap
  useEffect(() => {
    if (!isSupabaseConfigured) return;

    let isMounted = true;
    const syncSession = async (
      session: Awaited<ReturnType<typeof getCurrentSession>>,
      event?: string
    ) => {
      if (!isMounted) return;

      if (event === 'PASSWORD_RECOVERY') {
        isPasswordRecoveryRef.current = true;
        setIsPasswordRecovery(true);
        setCurrentScreen('auth');
        return;
      }

      if (!session?.user) {
        realtimeService.teardown();
        setCurrentUserId(null);
        setJoinedPrinters([]);
        setJobs([]);
        isPasswordRecoveryRef.current = false;
        setIsPasswordRecovery(false);
        setCurrentScreen('auth');
        return;
      }

      if (isPasswordRecoveryRef.current) {
        setCurrentScreen('auth');
        return;
      }

      if (!isUserEmailConfirmed(session)) {
        await signOutUser();
        if (!isMounted) return;
        realtimeService.teardown();
        setCurrentUserId(null);
        setJoinedPrinters([]);
        setJobs([]);
        setCurrentScreen('auth');
        return;
      }

      const uid = session.user.id;
      const email = session.user.email || '';
      setCurrentUserId(uid);

      const profile = await fetchUserProfile(uid);
      if (!isMounted) return;

      if (!profile) {
        setUserProfile({ username: '', displayName: '', phone: '', email });
        setCurrentScreen('onboarding');
        return;
      }

      setUserProfile({
        username: profile.username,
        displayName: profile.display_name,
        phone: profile.phone || '',
        email,
      });
      setCurrentScreen('main');
      await refreshRealPrinters(uid);
      const dbJobs = await fetchUserJobs(uid);
      if (isMounted) {
        setJobs(
          dbJobs.map((j) => ({
            id: j.id,
            printerName: j.printer_name || 'Printer',
            status: j.status,
            layout: `${j.file_count} file(s)`,
            copies: 1,
            createdAt: new Date(j.created_at).toLocaleString(),
          }))
        );
      }
    };

    getCurrentSession().then((s) => syncSession(s));
    const unsubscribeAuth = onAuthChange((session, event) => {
      void syncSession(session, event);
    });

    return () => {
      isMounted = false;
      unsubscribeAuth();
    };
  }, [refreshRealPrinters]);

  // Authenticated, user-scoped Realtime WebSocket subscription (v1)
  useEffect(() => {
    if (!isSupabaseConfigured || !currentUserId || currentScreen !== 'main') {
      realtimeService.teardown();
      return;
    }

    const unsubscribeRealtime = realtimeService.subscribeToRealtime(currentUserId);
    return () => {
      unsubscribeRealtime?.();
    };
  }, [currentUserId, currentScreen]);

  // Lifetime print stats
  const [stats, setStats] = useState({
    totalPrinted: 14,
    pagesSaved: 28,
  });

  // Jobs history state
  const [jobs, setJobs] = useState<UIJob[]>(
    isSupabaseConfigured
      ? []
      : [
        {
          id: 'job-sample-1',
          printerName: 'Epson L380',
          status: 'printed',
          layout: '4 on 1 (Photos)',
          copies: 1,
          createdAt: 'Today, 2:15 PM',
        },
      ]
  );

  const currentPrinter: JoinedPrinter =
    joinedPrinters.find((p) => p.id === activePrinterId) ||
    joinedPrinters[0] || {
      id: '',
      name: 'No Printer Joined',
      isOnline: false,
      status: 'pending',
    };

  // Realtime toasts state
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const addToast = (toast: Omit<ToastItem, 'id' | 'timestamp'>) => {
    const id = safeRandomUUID();
    const item: ToastItem = { ...toast, id, timestamp: Date.now() };
    setToasts((prev) => [...prev, item]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
  };

  const handleDismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const joinedPrintersRef = useRef<JoinedPrinter[]>(joinedPrinters);
  useEffect(() => {
    joinedPrintersRef.current = joinedPrinters;
  }, [joinedPrinters]);

  const lastJobStatusRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const resolvePrinterName = (printerId: string) =>
      joinedPrintersRef.current.find((p) => p.id === printerId)?.name || 'Printer';

    const unsubscribeJob = realtimeService.onJobUpdate((update) => {
      const targetName = resolvePrinterName(update.printerId);
      setJobs((prev) =>
        prev.map((j) => (j.id === update.jobId ? { ...j, status: update.status } : j))
      );

      const prevNotified = lastJobStatusRef.current.get(update.jobId);
      if (prevNotified === update.status) return;
      lastJobStatusRef.current.set(update.jobId, update.status);

      if (update.status === 'claimed') {
        addToast({
          type: 'job',
          status: 'claimed',
          title: 'Job Claimed',
          message: `${targetName} has claimed your job and verified decryption in RAM.`,
          printerName: targetName,
        });
      } else if (update.status === 'printing') {
        addToast({
          type: 'job',
          status: 'printing',
          title: 'Printing In Progress',
          message: `${targetName} is printing your sheets now.`,
          printerName: targetName,
        });
      } else if (update.status === 'printed') {
        addToast({
          type: 'job',
          status: 'printed',
          title: 'Print Complete',
          message: `Your document is printed and ready for pickup!`,
          printerName: targetName,
        });
      } else if (update.status === 'failed') {
        addToast({
          type: 'job',
          status: 'failed',
          title: 'Print Failed',
          message: update.errorMessage || 'Printing failed. Check printer queue.',
          printerName: targetName,
        });
      }
    });

    const unsubscribeAlert = realtimeService.onPrinterAlert((alert) => {
      const targetName = resolvePrinterName(alert.printerId);
      addToast({
        type: 'hardware',
        hardwareEvent: alert.eventType,
        title: 'Printer Alert',
        message: alert.message,
        printerName: targetName,
      });
    });

    return () => {
      unsubscribeJob();
      unsubscribeAlert();
    };
  }, []);

  // Photo handlers
  const handlePhotoSelected = (slotIndex: number, file: File) => {
    const newPhotos = [...photos];
    newPhotos[slotIndex] = file;
    setPhotos(newPhotos);

    const reader = new FileReader();
    reader.onload = (e) => {
      const newPreviews = [...photoPreviews];
      newPreviews[slotIndex] = e.target?.result as string;
      setPhotoPreviews(newPreviews);
    };
    reader.readAsDataURL(file);
  };

  const handleUpdateSlotConfig = (slotIndex: number, update: Partial<SlotConfig>) => {
    setSlotConfigs((prev) => {
      const copy = [...prev];
      copy[slotIndex] = { ...(copy[slotIndex] || { fitMode: 'cover', rotation: 0 }), ...update };
      return copy;
    });
  };

  const handlePhotoRemoved = (slotIndex: number) => {
    const newPhotos = [...photos];
    newPhotos[slotIndex] = null;
    setPhotos(newPhotos);

    const newPreviews = [...photoPreviews];
    newPreviews[slotIndex] = null;
    setPhotoPreviews(newPreviews);

    handleUpdateSlotConfig(slotIndex, { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 });
  };

  // Check if ready to print
  const hasPhotos = photoPreviews.some((p) => p !== null);
  const canPrint = activeTab === 'photos' ? hasPhotos : documentFile !== null;

  // Print button click opens Final Preview Screen (retaining state if user backs out)
  const handlePrintClick = () => {
    if (!canPrint || isSubmitting) return;
    setSubmissionError(null);
    setIsFinalPreviewOpen(true);
  };

  // Print submission handler triggered from FinalPreviewModal "Confirm & Print"
  const handleConfirmPrint = async () => {
    if (!canPrint || isSubmitting) return;

    setIsSubmitting(true);
    setSuccessMessage(null);
    setSubmissionError(null);

    try {
      let targetPrinter = currentPrinter;

      if (isSupabaseConfigured) {
        if (!targetPrinter?.id || !targetPrinter.publicKey) {
          throw new Error('No verified printer selected. Join or pair a printer first.');
        }
        if (targetPrinter.trustStatus !== 'verified') {
          setIsPrintersOpen(true);
          throw new Error(
            targetPrinter.trustMessage ||
            'Verify this printer key fingerprint on this device before printing.'
          );
        }
      }

      if (targetPrinter.publicKey) {
        // Collect raw files from photos or document
        const filesToUpload: { name: string; type: string; data: Uint8Array }[] = [];
        const slotsToSubmit: any[] = [];

        if (activeTab === 'photos') {
          const layoutDef = LAYOUT_DEFINITIONS[currentLayout];
          for (let i = 0; i < photos.length; i++) {
            const photo = photos[i];
            if (photo) {
              const slotDef = layoutDef.slots.find((s) => s.slotIndex === i) || layoutDef.slots[0];
              const slotEl = document.querySelector<HTMLElement>(`.photo-slot[data-slot-index="${i}"]`);
              const screenDims = slotEl ? { width: slotEl.clientWidth, height: slotEl.clientHeight } : undefined;

              const bakedBytes = await bakeSlotImage({
                file: photo,
                config: slotConfigs[i] || { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
                slotDimensionsMm: {
                  widthMm: slotDef.widthMm,
                  heightMm: slotDef.heightMm,
                },
                screenSlotDimensions: screenDims,
              });

              const fIdx = filesToUpload.length;
              filesToUpload.push({
                name: `slot_${i}_${photo.name.replace(/\.[^/.]+$/, '')}.jpg`,
                type: 'image/jpeg',
                data: bakedBytes,
              });
              slotsToSubmit.push({
                slotIndex: i,
                fileIndex: fIdx,
                fitMode: 'cover',
                rotation: 0,
                scale: 1,
                offsetX: 0,
                offsetY: 0,
              });
            }
          }
        } else if (documentFile) {
          const buf = await documentFile.arrayBuffer();
          filesToUpload.push({
            name: documentFile.name,
            type: documentFile.type || 'application/pdf',
            data: new Uint8Array(buf),
          });
          slotsToSubmit.push({
            slotIndex: 0,
            fileIndex: 0,
            fitMode: 'contain',
            rotation: 0,
            scale: 1,
            offsetX: 0,
            offsetY: 0,
          });
        }

        if (filesToUpload.length === 0) {
          throw new Error('Please select at least one photo or document to print.');
        }

        const submitRes = await submitRealPrintJob({
          printerId: targetPrinter.id,
          printerPublicKey: targetPrinter.publicKey,
          keyVersion: targetPrinter.keyVersion ?? 1,
          files: filesToUpload,
          options: {
            layout: activeTab === 'photos' ? currentLayout : '1-on-1',
            copies,
            color,
            quality,
            includeNameStamp,
          },
          slots: slotsToSubmit,
          userProfile,
        });

        const newJob: UIJob = {
          id: submitRes.jobId,
          printerName: targetPrinter.name,
          status: 'pending',
          layout: activeTab === 'photos' ? `${currentLayout} (Photos)` : 'Document (PDF)',
          copies,
          createdAt: 'Just now',
        };

        setJobs((prev) => [newJob, ...prev]);
        setSuccessMessage(`Encrypted job sent to ${targetPrinter.name}!`);
      } else {
        // Fallback simulation mode
        const jobId = safeRandomUUID();
        const newJob: UIJob = {
          id: jobId,
          printerName: targetPrinter.name,
          status: 'pending',
          layout: activeTab === 'photos' ? `${currentLayout} (Photos)` : 'Document (PDF)',
          copies,
          createdAt: 'Just now',
        };

        setJobs((prev) => [newJob, ...prev]);
        setSuccessMessage(`Print job submitted securely to ${targetPrinter.name}!`);
        realtimeService.simulateJobLifecycle(jobId, targetPrinter.id);
      }

      // Calculate pages saved via N-on-1 photo layouts
      let saved = 0;
      if (activeTab === 'photos') {
        const slotCount = currentLayout === '4-on-1' ? 4 : currentLayout === '3-on-1' ? 3 : currentLayout === '2-on-1' ? 2 : 1;
        saved = (slotCount - 1) * copies;
      }
      setStats((prev) => ({
        totalPrinted: prev.totalPrinted + copies,
        pagesSaved: prev.pagesSaved + Math.max(0, saved),
      }));

      // Clean up workspace state upon confirmed print
      setPhotos([null, null, null, null]);
      setPhotoPreviews([null, null, null, null]);
      setSlotConfigs([
        { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
        { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
        { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
        { fitMode: 'cover', rotation: 0, scale: 1, offsetX: 0, offsetY: 0 },
      ]);
      setDocumentFile(null);
      setCopies(1);

      // Close the final preview modal
      setIsFinalPreviewOpen(false);

      // Clear success banner after 4.5 seconds
      setTimeout(() => setSuccessMessage(null), 4500);
    } catch (err: any) {
      console.error('[PrintIt Submission Error]:', err);
      const msg = err?.message || 'Failed to submit print job.';
      setSubmissionError(msg);
      addToast({
        type: 'job',
        status: 'failed',
        title: 'Print Submission Failed',
        message: msg,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    try {
      if (isSupabaseConfigured) {
        await cancelRealPrintJob(jobId);
      }
      setJobs((prev) =>
        prev.map((j) => (j.id === jobId ? { ...j, status: 'cancelled' } : j))
      );
    } catch (err: any) {
      addToast({
        type: 'job',
        status: 'failed',
        title: 'Cancel Failed',
        message: err?.message || 'Could not cancel print job.',
      });
    }
  };

  const handleAddPrinter = (
    code: string,
    joinedInfo?: { id: string; name: string; publicKey?: string; fingerprint?: string; status: 'active' | 'pending' }
  ) => {
    const newPrinter: JoinedPrinter = {
      id: joinedInfo?.id || safeRandomUUID(),
      name: joinedInfo?.name || `Joined Printer (${code.slice(0, 4)})`,
      isOnline: true,
      joinCode: isSupabaseConfigured ? undefined : code,
      publicKey: joinedInfo?.publicKey,
      fingerprint: joinedInfo?.fingerprint,
      status: joinedInfo?.status || 'active',
      trustStatus: 'verified',
    };
    setJoinedPrinters((prev) => {
      const exists = prev.some((p) => p.id === newPrinter.id);
      return exists ? prev.map((p) => (p.id === newPrinter.id ? { ...p, ...newPrinter } : p)) : [...prev, newPrinter];
    });
    setActivePrinterId(newPrinter.id);
  };

  const handleRegisterOwnedPrinter = (printer: JoinedPrinter) => {
    if (printer.fingerprint) {
      approvedPairingFingerprintsRef.current.set(printer.name, printer.fingerprint);
    }
    setJoinedPrinters((prev) => {
      const filtered = prev.filter((p) => p.name !== printer.name);
      return [{ ...printer, trustStatus: 'verified' }, ...filtered];
    });
    setActivePrinterId(printer.id);
    addToast({
      type: 'info',
      title: 'Printer Paired Successfully',
      message: `${printer.name} is now linked to your account as an owned printer!`,
    });
  };

  // Auth & Onboarding Handlers
  const handleLoginSuccess = async (email: string) => {
    setUserProfile((prev) => ({ ...prev, email }));
    if (isSupabaseConfigured) {
      const session = await getCurrentSession();
      if (session?.user && isUserEmailConfirmed(session)) {
        setCurrentUserId(session.user.id);
        const existingProfile = await fetchUserProfile(session.user.id);
        if (existingProfile) {
          setUserProfile({
            username: existingProfile.username,
            displayName: existingProfile.display_name,
            phone: existingProfile.phone || '',
            email,
          });
          setCurrentScreen('main');
          await refreshRealPrinters(session.user.id);
          const dbJobs = await fetchUserJobs(session.user.id);
          setJobs(
            dbJobs.map((j) => ({
              id: j.id,
              printerName: j.printer_name || 'Printer',
              status: j.status,
              layout: `${j.file_count} file(s)`,
              copies: 1,
              createdAt: new Date(j.created_at).toLocaleString(),
            }))
          );
          return;
        }
      }
    }
    setCurrentScreen('onboarding');
  };

  const handleOnboardingComplete = async (profile: { displayName: string; username: string; phone: string }) => {
    if (isSupabaseConfigured && currentUserId) {
      const saved = await upsertUserProfile(currentUserId, profile);
      setUserProfile((prev) => ({
        ...prev,
        displayName: saved.display_name,
        username: saved.username,
        phone: saved.phone || '',
      }));
      setCurrentScreen('main');
      await refreshRealPrinters(currentUserId);
      return;
    }

    setUserProfile((prev) => ({
      ...prev,
      displayName: profile.displayName,
      username: profile.username,
      phone: profile.phone,
    }));
    setCurrentScreen('main');
  };

  const handleLogout = async () => {
    realtimeService.teardown();
    if (isSupabaseConfigured) {
      await signOutUser();
    }
    setCurrentUserId(null);
    setIsPasswordRecovery(false);
    setCurrentScreen('auth');
  };

  // If currently in Auth Screen
  if (currentScreen === 'auth') {
    return (
      <div className="app-root">
        <Header
          printerName={currentPrinter.name}
          isOnline={currentPrinter.isOnline}
          username={userProfile.username}
          displayName={userProfile.displayName}
          pendingJobsCount={jobs.filter((j) => j.status === 'pending').length}
          theme={theme}
          onToggleTheme={toggleTheme}
          onOpenHistory={() => setIsHistoryOpen(true)}
          onOpenProfile={() => setIsProfileOpen(true)}
          onOpenPrinters={() => setIsPrintersOpen(true)}
          currentScreen={currentScreen}
          onNavigateScreen={!isSupabaseConfigured ? setCurrentScreen : undefined}
        />
        <LoginScreen
          onLogin={handleLoginSuccess}
          onDemoBypass={!isSupabaseConfigured ? () => setCurrentScreen('main') : undefined}
          isRecoveryMode={isPasswordRecovery}
          onRecoveryComplete={async () => {
            isPasswordRecoveryRef.current = false;
            setIsPasswordRecovery(false);
            const session = await getCurrentSession();
            if (session?.user) {
              await handleLoginSuccess(session.user.email || '');
            } else {
              setCurrentScreen('auth');
            }
          }}
        />
      </div>
    );
  }

  // If currently in Onboarding Screen
  if (currentScreen === 'onboarding') {
    return (
      <div className="app-root">
        <Header
          printerName={currentPrinter.name}
          isOnline={currentPrinter.isOnline}
          username={userProfile.username}
          displayName={userProfile.displayName}
          pendingJobsCount={jobs.filter((j) => j.status === 'pending').length}
          theme={theme}
          onToggleTheme={toggleTheme}
          onOpenHistory={() => setIsHistoryOpen(true)}
          onOpenProfile={() => setIsProfileOpen(true)}
          onOpenPrinters={() => setIsPrintersOpen(true)}
          currentScreen={currentScreen}
          onNavigateScreen={!isSupabaseConfigured ? setCurrentScreen : undefined}
        />
        <OnboardingScreen
          initialEmail={userProfile.email}
          onComplete={handleOnboardingComplete}
        />
      </div>
    );
  }

  // Production HTTPS Enforcement: Block execution in production when insecure context detected
  if (import.meta.env.PROD && !isSecure) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '24px', textAlign: 'center', background: '#090d16', color: '#f1f5f9' }}>
        <ShieldAlert size={56} color="#ef4444" style={{ marginBottom: '16px' }} />
        <h1 style={{ fontSize: '1.5rem', fontWeight: 700, marginBottom: '8px' }}>Open this app over HTTPS</h1>
        <p style={{ maxWidth: '420px', color: '#94a3b8', fontSize: '0.9rem', lineHeight: 1.5, marginBottom: '20px' }}>
          PrintIt requires a secure context (HTTPS) to safeguard end-to-end cryptographic operations, credential handling, and hardware isolation.
        </p>
        <div style={{ background: '#1e293b', padding: '12px 18px', borderRadius: '8px', fontSize: '0.8rem', color: '#cbd5e1' }}>
          Please access via <strong>https://</strong> or <strong>localhost</strong>.
        </div>
      </div>
    );
  }

  // Main Workspace
  return (
    <div className="app-root">
      {/* Dev-Only Insecure Context Banner */}
      {!isSecure && (
        <div
          style={{
            background: '#78350f',
            color: '#fef3c7',
            padding: '8px 16px',
            fontSize: '0.78rem',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            textAlign: 'center',
            borderBottom: '1px solid #92400e',
            zIndex: 9999,
          }}
        >
          <AlertTriangle size={15} style={{ flexShrink: 0 }} />
          <span>
            <strong>Insecure context:</strong> Some features are unavailable (clipboard, crypto.subtle).
          </span>
        </div>
      )}

      <Header
        printerName={currentPrinter.name}
        isOnline={currentPrinter.isOnline}
        username={userProfile.username}
        displayName={userProfile.displayName}
        pendingJobsCount={jobs.filter((j) => j.status === 'pending').length}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenHistory={() => setIsHistoryOpen(true)}
        onOpenProfile={() => setIsProfileOpen(true)}
        onOpenPrinters={() => setIsPrintersOpen(true)}
        currentScreen={currentScreen}
        onNavigateScreen={setCurrentScreen}
      />

      <main className="main-content">
        {/* Success Alert Banner */}
        {successMessage && (
          <div
            style={{
              background: 'rgba(16, 185, 129, 0.15)',
              border: '1px solid var(--accent-emerald)',
              borderRadius: 'var(--radius-md)',
              padding: '12px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              color: 'var(--accent-emerald)',
              fontSize: '0.9rem',
              fontWeight: 600,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <CheckCircle size={18} />
              <span>{successMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setIsHistoryOpen(true)}
              style={{
                background: 'var(--accent-emerald)',
                color: 'white',
                border: 'none',
                borderRadius: 'var(--radius-sm)',
                padding: '5px 12px',
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              View Queue →
            </button>
          </div>
        )}

        {/* Mode Switcher Tabs */}
        <div className="mode-tabs">
          <button
            type="button"
            className={`mode-tab-btn ${activeTab === 'photos' ? 'active' : ''}`}
            onClick={() => setActiveTab('photos')}
          >
            <ImageIcon size={18} style={{ flexShrink: 0 }} />
            <span className="tab-label-full">Photo Print & Layout</span>
            <span className="tab-label-short">Photos</span>
          </button>
          <button
            type="button"
            className={`mode-tab-btn ${activeTab === 'documents' ? 'active' : ''}`}
            onClick={() => setActiveTab('documents')}
          >
            <FileText size={18} style={{ flexShrink: 0 }} />
            <span className="tab-label-full">PDF Documents</span>
            <span className="tab-label-short">PDFs</span>
          </button>
        </div>

        {/* Main Workspace */}
        <div className="print-workspace">
          {/* Left Column: Interactive A4 Preview */}
          {activeTab === 'photos' ? (
            <A4PreviewSheet
              layout={currentLayout}
              photoPreviews={photoPreviews}
              onPhotoSelected={handlePhotoSelected}
              onPhotoRemoved={handlePhotoRemoved}
              includeNameStamp={includeNameStamp}
              displayName={userProfile.displayName}
              phone={userProfile.phone}
              color={color}
              slotConfigs={slotConfigs}
              onUpdateSlotConfig={handleUpdateSlotConfig}
            />
          ) : (
            <DocumentsTab
              documentFile={documentFile}
              onDocumentSelected={(file) => setDocumentFile(file)}
              onDocumentRemoved={() => setDocumentFile(null)}
            />
          )}

          {/* Right Column: Controls, Layout Bar, and Print Button */}
          <div className="controls-panel">
            {/* Controls Card: Copies, Color, Quality, Name Stamp */}
            <ControlsCard
              copies={copies}
              onCopiesChange={setCopies}
              color={color}
              onColorChange={setColor}
              quality={quality}
              onQualityChange={setQuality}
              includeNameStamp={includeNameStamp}
              onIncludeNameStampChange={setIncludeNameStamp}
            />

            {/* Bottom Horizontal Layout Bar (For Photos) */}
            {activeTab === 'photos' && (
              <div>
                <span
                  style={{
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    color: 'var(--text-secondary)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  Layout Selection
                </span>
                <LayoutSelectorBar
                  currentLayout={currentLayout}
                  onSelectLayout={setCurrentLayout}
                />
              </div>
            )}

            {/* Print Action Button */}
            <button
              type="button"
              className="btn-print"
              disabled={!canPrint || isSubmitting}
              onClick={handlePrintClick}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={20} className="animate-spin" />
                  <span>Encrypting & Sending...</span>
                </>
              ) : (
                <span>Send to {currentPrinter.name}</span>
              )}
            </button>
          </div>
        </div>
      </main>

      {/* History & Queue Modal */}
      <HistoryModal
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        jobs={jobs}
        onCancelJob={handleCancelJob}
      />

      {/* Profile & Stats Modal */}
      <ProfileModal
        isOpen={isProfileOpen}
        onClose={() => setIsProfileOpen(false)}
        userProfile={userProfile}
        onUpdateProfile={async (updated) => {
          if (isSupabaseConfigured && currentUserId) {
            await upsertUserProfile(currentUserId, {
              username: userProfile.username,
              displayName: updated.displayName,
              phone: updated.phone,
            });
          }
          setUserProfile((prev) => ({
            ...prev,
            displayName: updated.displayName,
            phone: updated.phone,
          }));
        }}
        onLogout={handleLogout}
        joinedPrinters={joinedPrinters}
        onOpenPrintersModal={() => setIsPrintersOpen(true)}
        theme={theme}
        onToggleTheme={toggleTheme}
        stats={stats}
        onNavigateScreen={!isSupabaseConfigured ? setCurrentScreen : undefined}
      />

      {/* Printer Switching & Join Code Modal */}
      <JoinPrinterModal
        isOpen={isPrintersOpen}
        onClose={() => setIsPrintersOpen(false)}
        joinedPrinters={joinedPrinters}
        activePrinterId={activePrinterId}
        currentUserId={currentUserId}
        onSelectPrinter={(id) => setActivePrinterId(id)}
        onAddPrinter={handleAddPrinter}
        onRegisterOwnedPrinter={handleRegisterOwnedPrinter}
        onRefreshPrinters={() => refreshRealPrinters(currentUserId)}
      />

      {/* Final Print Confirmation & WYSIWYG Review Modal */}
      <FinalPreviewModal
        isOpen={isFinalPreviewOpen}
        onClose={() => setIsFinalPreviewOpen(false)}
        onConfirm={handleConfirmPrint}
        activeTab={activeTab}
        layout={currentLayout}
        photoPreviews={photoPreviews}
        slotConfigs={slotConfigs}
        documentFile={documentFile}
        copies={copies}
        color={color}
        quality={quality}
        includeNameStamp={includeNameStamp}
        displayName={userProfile.displayName}
        phone={userProfile.phone}
        printerName={currentPrinter.name}
        isSubmitting={isSubmitting}
        errorMessage={submissionError}
      />

      {/* Live In-App Toast Notifications */}
      <ToastNotification
        toasts={toasts}
        onDismiss={handleDismissToast}
        onOpenQueue={() => setIsHistoryOpen(true)}
      />
    </div>
  );
};
