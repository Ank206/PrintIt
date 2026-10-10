import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ChevronLeft, ChevronRight, Loader2, FileText, ZoomIn, ZoomOut } from 'lucide-react';

// Configure the PDF.js web worker cleanly
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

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

  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(1.0);

  // Load the document when file changes
  useEffect(() => {
    if (!file) {
      setPdfDoc(null);
      setTotalPages(0);
      setCurrentPage(1);
      return;
    }

    let isCancelled = false;
    setIsLoading(true);
    setError(null);

    const loadPdf = async () => {
      try {
        const arrayBuffer = await file.arrayBuffer();
        if (isCancelled) return;

        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(arrayBuffer),
          // Disable unneeded features to prevent any console logging
          isEvalSupported: false,
        });

        const doc = await loadingTask.promise;
        if (isCancelled) return;

        setPdfDoc(doc);
        setTotalPages(doc.numPages);
        setCurrentPage(1);
      } catch (err: any) {
        console.error('PDF parsing error:', err);
        if (!isCancelled) {
          setError('Could not render PDF preview. The file will still print securely.');
        }
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    };

    loadPdf();

    return () => {
      isCancelled = true;
    };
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
        
        // Target container width
        const containerWidth = canvas.parentElement?.clientWidth || 360;
        // Scale to fit width nicely with user zoom multiplier
        const fitScale = (containerWidth / baseViewport.width) * 0.96 * zoomScale;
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
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 14px',
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-subtle)',
          fontSize: '0.8rem',
          flexWrap: 'wrap',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          <FileText size={15} color="var(--accent-blue)" />
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            Page {currentPage} of {totalPages || 1}
          </span>
        </div>

        {/* Page navigation controls */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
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
          maxHeight: maxHeight,
          overflow: 'auto',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'flex-start',
          padding: '16px',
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
              gap: '8px',
            }}
          >
            <FileText size={42} color="var(--accent-blue)" />
            <p style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)' }}>
              {file.name}
            </p>
            <span style={{ fontSize: '0.78rem' }}>
              {(file.size / (1024 * 1024)).toFixed(2)} MB • Non-Editable Document
            </span>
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
              pointerEvents: 'none', // Strictly non-editable and non-selectable
            }}
          />
        )}
      </div>
    </div>
  );
};
