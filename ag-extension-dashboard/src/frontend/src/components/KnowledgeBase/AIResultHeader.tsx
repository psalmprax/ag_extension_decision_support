import React from 'react';
import { Brain, Zap, BookOpen, VolumeX, Volume2, Check, Copy, Bookmark } from 'lucide-react';
import type { KnowledgeEvidenceStatus } from '@/api/knowledgeService';

export const AIResultHeader: React.FC<{
  result: { cached?: boolean; query?: string; evidenceStatus?: KnowledgeEvidenceStatus };
  isSpeaking: boolean;
  copied: boolean;
  savedBookmark: boolean;
  onToggleSpeech: () => void;
  onCopy: () => void;
  onBookmark: () => void;
}> = ({
  result,
  isSpeaking,
  copied,
  savedBookmark,
  onToggleSpeech,
  onCopy,
  onBookmark,
}) => (
  <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6 pb-6 border-b border-slate-200 dark:border-white/10">
    <div className="flex items-center gap-4 min-w-0">
      <div className="w-12 h-12 rounded-xl bg-emerald-500/10 border border-emerald-500/40 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-lg shrink-0">
        <Brain className="w-6 h-6" />
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xxs font-medium px-2.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
            Answer
          </span>
          {result.cached && (
            <span className="text-xxs font-medium px-2 py-0.5 rounded-md bg-slate-500/10 text-slate-700 dark:text-theme-text-secondary border border-slate-500/30 flex items-center gap-1">
              <Zap className="w-2.5 h-2.5 fill-current" />
              Saved answer
            </span>
          )}
          {result.evidenceStatus === 'verified_sources' && (
            <span className="text-xxs font-medium px-2 py-0.5 rounded-md bg-slate-500/10 text-slate-700 dark:text-theme-text-secondary border border-slate-500/30 flex items-center gap-1">
              <BookOpen aria-hidden="true" className="w-3 h-3" />
              Sources retrieved
            </span>
          )}
        </div>
        <h2 className="text-lg sm:text-xl font-medium text-slate-900 dark:text-white mt-1 truncate">
          {result.query ? `"${result.query}"` : 'Agronomic Synthesis'}
        </h2>
      </div>
    </div>

    <div className="flex items-center gap-2 flex-wrap w-full lg:w-auto justify-start lg:justify-end">
      <button
        onClick={onToggleSpeech}
        className={`p-2.5 rounded-xl border text-xs font-medium transition-all flex items-center gap-1.5 ${
          isSpeaking
            ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/40 animate-pulse'
            : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200 hover:text-slate-900 dark:bg-white/5 dark:text-theme-text-secondary dark:border-white/10 dark:hover:bg-white/10 dark:hover:text-white'
        }`}
        title="Voice Briefing"
      >
        {isSpeaking ? <VolumeX className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Volume2 className="w-4 h-4" />}
        <span className="hidden sm:inline">{isSpeaking ? 'Stop Audio' : 'Audio Brief'}</span>
      </button>

      <button
        onClick={onCopy}
        className="p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 hover:text-slate-900 border border-slate-200 dark:bg-white/5 dark:hover:bg-white/10 dark:text-theme-text-secondary dark:hover:text-white dark:border-white/10 text-xs font-medium transition-all flex items-center gap-1.5 active:scale-95"
        title="Copy Summary"
      >
        {copied ? <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-4 h-4" />}
        <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
      </button>

      <button
        onClick={onBookmark}
        className={`p-2.5 rounded-xl border text-xs font-medium transition-all flex items-center gap-1.5 ${
          savedBookmark
            ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40'
            : 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200 hover:text-slate-900 dark:bg-white/5 dark:text-theme-text-secondary dark:border-white/10 dark:hover:bg-white/10 dark:hover:text-white'
        }`}
        title="Bookmark Advisory"
      >
        <Bookmark className="w-4 h-4" />
        <span className="hidden sm:inline">{savedBookmark ? 'Saved' : 'Save'}</span>
      </button>
    </div>
  </div>
);
