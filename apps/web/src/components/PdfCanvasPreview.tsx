import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import PdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';
import { ChevronLeft, ChevronRight, Loader2, FileText, ZoomIn, ZoomOut, RefreshCw } from 'lucide-react';

interface PdfCanvasPreviewProps {
  file: File | null;
  maxHeight?: string;
  className?: string;
}

export const PdfCanvasPreview: React.FC<PdfCanvasPreviewProps> = ({
  file,
  maxHeight = '480px',
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<any>(null);
  const activeWorkerRef = useRef<{ rawWorker: Worker; pdfWorker: any } | null>(null);

  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(1.0);

  const cleanupWorker = () => {
    if (activeWorkerRef.current) {
      try {
        activeWorkerRef.current.pdfWorker?.destroy();
      } catch {}
      try {
        activeWorkerRef.current.rawWorker?.terminate();
      } catch {}
      activeWorkerRef.current = null;
    }
  };

  // Clean up workers on unmount
  useEffect(() => {
    return () => {
      cleanupWorker();
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {}
      }
    };
  }, []);

  // Load document with dedicated worker instance to avoid port collision
  const loadPdf = async () => {
    if (!file) {
      cleanupWorker();
      setPdfDoc(null);
      setTotalPages(0);
      setCurrentPage(1);
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const arrayBuffer = await file.arrayBuffer();
      let doc = null;
      let lastErr = null;

      // Strategy 1: Dedicated fresh inline worker instance (100% offline, isolated port)
      try {
        cleanupWorker();
        const rawWorker = new PdfjsWorker();
        const pdfWorker = pdfjsLib.PDFWorker.fromPort({ port: rawWorker as any });
        activeWorkerRef.current = { rawWorker, pdfWorker };

        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(arrayBuffer),
          worker: pdfWorker,
        });
        doc = await loadingTask.promise;
      } catch (err1) {
        lastErr = err1;
        console.warn('Dedicated inline worker attempt failed, trying fallback...', err1);
        cleanupWorker();
      }

      // Strategy 2: Direct getDocument fallback
      if (!doc) {
        try {
          const fallbackTask = pdfjsLib.getDocument({
            data: new Uint8Array(arrayBuffer),
          });
          doc = await fallbackTask.promise;
        } catch (err2) {
          lastErr = err2;
          console.warn('Direct fallback failed:', err2);
        }
      }

      if (doc) {
        setPdfDoc(doc);
        setTotalPages(doc.numPages);
        setCurrentPage(1);
      } else {
        throw lastErr || new Error('Unable to render PDF content');
      }
    } catch (err: any) {
      console.error('All PDF preview strategies failed:', err);
      setError(err?.message || 'Could not render PDF preview on this device.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadPdf();
  }, [file]);

  // Render the current page onto canvas
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;

    let isCancelled = false;

    const renderPage = async () => {
      try {
        if (renderTaskRef.current) {
          renderTaskRef.current.cancel();
          renderTaskRef.current = null;
        }

        const page = await pdfDoc.getPage(currentPage);
        if (isCancelled || !canvasRef.current) return;

        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Base unscaled viewport
        const baseViewport = page.getViewport({ scale: 1 });

        // Calculate available inner width excluding parent padding
        const parentElem = canvas.parentElement;
        const parentStyles = parentElem ? window.getComputedStyle(parentElem) : null;
        const padLeft = parentStyles ? parseFloat(parentStyles.paddingLeft) || 12 : 12;
        const padRight = parentStyles ? parseFloat(parentStyles.paddingRight) || 12 : 12;
        const availableWidth = Math.max(180, (parentElem?.clientWidth || 360) - padLeft - padRight);

        // Scale to fit available width perfectly with user zoom multiplier
        const fitScale = (availableWidth / baseViewport.width) * zoomScale;
        const viewport = page.getViewport({ scale: fitScale });

        // High-DPI crisp canvas rendering
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const renderContext = {
          canvasContext: ctx,
          viewport: viewport,
        };

        const renderTask = page.render(renderContext);
        renderTaskRef.current = renderTask;
        await renderTask.promise;
      } catch (err: any) {
        if (err?.name !== 'RenderingCancelledException') {
          console.error('Page render error:', err);
        }
      }
    };

    renderPage();

    return () => {
      isCancelled = true;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
      }
    };
  }, [pdfDoc, currentPage, zoomScale]);

  const handlePrevPage = () => {
    setCurrentPage((prev) => Math.max(1, prev - 1));
  };

  const handleNextPage = () => {
    setCurrentPage((prev) => Math.min(totalPages, prev + 1));
  };

  if (!file) return null;

  return (
    <div
      className={`pdf-canvas-container ${className}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
        boxSizing: 'border-box',
        background: 'var(--bg-surface-elevated)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
        boxShadow: 'var(--shadow-sm)',
      }}
    >
      {/* Top Read-Only Bar */}
      <div
        style={{
          width: '100%',
          maxWidth: '100%',
          minWidth: 0,
          boxSizing: 'border-box',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
          fontSize: '0.8rem',
          flexWrap: 'wrap',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
          <FileText size={15} color="var(--accent-blue)" style={{ flexShrink: 0 }} />
          <span style={{ fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
            Page {currentPage} of {totalPages || 1}
          </span>
        </div>

        {/* Page navigation controls */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: '3px 8px', fontSize: '0.75rem', borderRadius: 'var(--radius-sm)' }}
              disabled={currentPage <= 1 || isLoading}
              onClick={handlePrevPage}
              title="Previous Page"
            >
              <ChevronLeft size={14} />
            </button>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              {currentPage} / {totalPages}
            </span>
            <button
              type="button"
              className="btn-ghost"
              style={{ padding: '3px 8px', fontSize: '0.75rem', borderRadius: 'var(--radius-sm)' }}
              disabled={currentPage >= totalPages || isLoading}
              onClick={handleNextPage}
              title="Next Page"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}

        {/* Zoom Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
          <button
            type="button"
            className="btn-ghost"
            style={{ padding: '3px 8px', borderRadius: 'var(--radius-sm)' }}
            onClick={() => setZoomScale((prev) => Math.max(0.7, prev - 0.15))}
            title="Zoom Out"
          >
            <ZoomOut size={13} />
          </button>
          <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
            {Math.round(zoomScale * 100)}%
          </span>
          <button
            type="button"
            className="btn-ghost"
            style={{ padding: '3px 8px', borderRadius: 'var(--radius-sm)' }}
            onClick={() => setZoomScale((prev) => Math.min(1.6, prev + 0.15))}
            title="Zoom In"
          >
            <ZoomIn size={13} />
          </button>
        </div>
      </div>

      {/* Main Canvas Area */}
      <div
        style={{
          width: '100%',
          maxWidth: '100%',
          minWidth: 0,
          boxSizing: 'border-box',
          maxHeight: maxHeight,
          overflow: 'auto',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'flex-start',
          padding: '12px',
          background: 'rgba(0, 0, 0, 0.08)',
          position: 'relative',
        }}
      >
        {isLoading && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
              background: 'rgba(0, 0, 0, 0.3)',
              backdropFilter: 'blur(3px)',
              zIndex: 10,
              color: '#fff',
            }}
          >
            <Loader2 size={24} className="animate-spin" />
            <span style={{ fontSize: '0.8rem' }}>Rendering Preview...</span>
          </div>
        )}

        {error ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '36px 16px',
              textAlign: 'center',
              color: 'var(--text-muted)',
              gap: '12px',
            }}
          >
            <FileText size={42} color="var(--accent-blue)" />
            <div>
              <p style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                {file.name}
              </p>
              <p style={{ fontSize: '0.78rem', marginTop: '2px' }}>
                {(file.size / (1024 * 1024)).toFixed(2)} MB • Non-Editable Document
              </p>
            </div>
            <button
              type="button"
              className="btn-ghost"
              onClick={loadPdf}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '0.78rem',
                padding: '6px 14px',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <RefreshCw size={13} />
              <span>Retry Preview</span>
            </button>
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            style={{
              display: 'block',
              background: '#ffffff',
              boxShadow: 'var(--shadow-sheet)',
              borderRadius: '3px',
              maxWidth: '100%',
              userSelect: 'none',
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
    </div>
  );
};
