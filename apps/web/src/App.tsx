import React, { useState, useEffect } from 'react';
import { Image as ImageIcon, FileText, CheckCircle, Loader2 } from 'lucide-react';
import { LayoutType, PrintQuality } from '@printit/shared';
import { Header } from './components/Header.js';
import { A4PreviewSheet } from './components/A4PreviewSheet.js';
import { LayoutSelectorBar } from './components/LayoutSelectorBar.js';
import { ControlsCard } from './components/ControlsCard.js';
import { DocumentsTab } from './components/DocumentsTab.js';
import { HistoryModal, UIJob } from './components/HistoryModal.js';
import { ProfileModal } from './components/ProfileModal.js';
import { JoinPrinterModal, JoinedPrinter } from './components/JoinPrinterModal.js';
import { LoginScreen } from './components/LoginScreen.js';
import { OnboardingScreen } from './components/OnboardingScreen.js';

export const App: React.FC = () => {
  // Theme state: dark / light with localStorage persistence
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('printit-theme') as 'dark' | 'light') || 'dark';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('printit-theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  // Screen flow navigation: 'main' (workspace), 'auth' (login), 'onboarding' (profile setup)
  const [currentScreen, setCurrentScreen] = useState<'main' | 'auth' | 'onboarding'>('main');

  // Modals state
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isPrintersOpen, setIsPrintersOpen] = useState(false);

  // App navigation inside main workspace
  const [activeTab, setActiveTab] = useState<'photos' | 'documents'>('photos');

  // Photo layout state
  const [currentLayout, setCurrentLayout] = useState<LayoutType>('4-on-1');
  const [photos, setPhotos] = useState<(File | null)[]>([null, null, null, null]);
  const [photoPreviews, setPhotoPreviews] = useState<(string | null)[]>([null, null, null, null]);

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
  const [userProfile, setUserProfile] = useState({
    username: 'anush_k',
    displayName: 'Anush Kapoor',
    phone: '+91 98765 43210',
    email: 'anush@example.com',
  });

  // Printer & Membership state
  const [joinedPrinters, setJoinedPrinters] = useState<JoinedPrinter[]>([
    {
      id: 'f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
      name: 'Epson L380',
      isOnline: true,
      isOwner: true,
      joinCode: '5555-5555-5555-5555-55',
      status: 'active',
    },
    {
      id: 'a12b34cd-56ef-78gh-90ij-1234567890ab',
      name: 'Office LaserJet Pro',
      isOnline: false,
      isOwner: false,
      status: 'approved',
    },
  ]);
  const [activePrinterId, setActivePrinterId] = useState<string>('f81d4fae-7dec-11d0-a765-00a0c91e6bf6');

  // Lifetime print stats
  const [stats, setStats] = useState({
    totalPrinted: 14,
    pagesSaved: 28,
  });

  // Jobs history state
  const [jobs, setJobs] = useState<UIJob[]>([
    {
      id: 'job-sample-1',
      printerName: 'Epson L380',
      status: 'printed',
      layout: '4 on 1 (Photos)',
      copies: 1,
      createdAt: 'Today, 2:15 PM',
    },
  ]);

  const currentPrinter = joinedPrinters.find((p) => p.id === activePrinterId) || joinedPrinters[0];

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

  const handlePhotoRemoved = (slotIndex: number) => {
    const newPhotos = [...photos];
    newPhotos[slotIndex] = null;
    setPhotos(newPhotos);

    const newPreviews = [...photoPreviews];
    newPreviews[slotIndex] = null;
    setPhotoPreviews(newPreviews);
  };

  // Check if ready to print
  const hasPhotos = photoPreviews.some((p) => p !== null);
  const canPrint = activeTab === 'photos' ? hasPhotos : documentFile !== null;

  // Print submission handler
  const handlePrint = async () => {
    if (!canPrint || isSubmitting) return;

    setIsSubmitting(true);
    setSuccessMessage(null);

    try {
      const jobId = crypto.randomUUID();

      // Client E2EE encryption simulation
      const newJob: UIJob = {
        id: jobId,
        printerName: currentPrinter.name,
        status: 'pending',
        layout: activeTab === 'photos' ? `${currentLayout} (Photos)` : 'Document (PDF)',
        copies,
        createdAt: 'Just now',
      };

      setJobs((prev) => [newJob, ...prev]);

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

      setSuccessMessage(`Print job submitted securely to ${currentPrinter.name}!`);

      // Clean up workspace state to prevent accidental duplicate submissions
      setPhotos([null, null, null, null]);
      setPhotoPreviews([null, null, null, null]);
      setDocumentFile(null);
      setCopies(1);

      // Clear success banner after 4.5 seconds
      setTimeout(() => setSuccessMessage(null), 4500);
    } catch (err) {
      console.error('Print submission error:', err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelJob = (jobId: string) => {
    setJobs((prev) =>
      prev.map((j) => (j.id === jobId ? { ...j, status: 'cancelled' } : j))
    );
  };

  const handleAddPrinter = (code: string) => {
    const newPrinter: JoinedPrinter = {
      id: crypto.randomUUID(),
      name: `Joined Printer (${code.slice(0, 4)})`,
      isOnline: true,
      joinCode: code,
      status: 'active',
    };
    setJoinedPrinters((prev) => [...prev, newPrinter]);
    setActivePrinterId(newPrinter.id);
  };

  // Auth & Onboarding Handlers
  const handleLoginSuccess = (email: string) => {
    setUserProfile((prev) => ({ ...prev, email }));
    setCurrentScreen('onboarding');
  };

  const handleOnboardingComplete = (profile: { displayName: string; username: string; phone: string }) => {
    setUserProfile((prev) => ({
      ...prev,
      displayName: profile.displayName,
      username: profile.username,
      phone: profile.phone,
    }));
    setCurrentScreen('main');
  };

  const handleLogout = () => {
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
          onNavigateScreen={setCurrentScreen}
        />
        <LoginScreen
          onLogin={handleLoginSuccess}
          onDemoBypass={() => setCurrentScreen('main')}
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
          onNavigateScreen={setCurrentScreen}
        />
        <OnboardingScreen
          initialEmail={userProfile.email}
          onComplete={handleOnboardingComplete}
        />
      </div>
    );
  }

  // Main Workspace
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
            <ImageIcon size={18} />
            <span>Photo Print & Layout</span>
          </button>
          <button
            type="button"
            className={`mode-tab-btn ${activeTab === 'documents' ? 'active' : ''}`}
            onClick={() => setActiveTab('documents')}
          >
            <FileText size={18} />
            <span>PDF Documents</span>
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
              onClick={handlePrint}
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
        onUpdateProfile={(updated) =>
          setUserProfile((prev) => ({
            ...prev,
            displayName: updated.displayName,
            phone: updated.phone,
          }))
        }
        onLogout={handleLogout}
        joinedPrinters={joinedPrinters}
        onOpenPrintersModal={() => setIsPrintersOpen(true)}
        theme={theme}
        onToggleTheme={toggleTheme}
        stats={stats}
      />

      {/* Printer Switching & Join Code Modal */}
      <JoinPrinterModal
        isOpen={isPrintersOpen}
        onClose={() => setIsPrintersOpen(false)}
        joinedPrinters={joinedPrinters}
        activePrinterId={activePrinterId}
        onSelectPrinter={(id) => setActivePrinterId(id)}
        onAddPrinter={handleAddPrinter}
      />
    </div>
  );
};
