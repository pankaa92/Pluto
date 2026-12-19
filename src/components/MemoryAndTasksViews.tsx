import React, { useEffect, useState } from 'react';
import {
  BookmarkPlus,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ExternalLink,
  Pencil,
  Pin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { MemoryCategory, MemoryItem, TaskItem, TaskStatus } from '../types/jarvis';
import {
  clearKnowledgeCache,
  deleteKnowledgeCacheEntry,
  loadKnowledgeCache,
  subscribeKnowledgeCacheUpdates,
  type KnowledgeCacheEntry,
} from '../lib/plutoMemoryEngine';

interface MemoryProps {
  userId?: string;
  memories: MemoryItem[];
  memoryEnabled: boolean;
  memoryAutoCapture: boolean;
  onToggleMemorySetting: (patch: { memoryEnabled?: boolean; memoryAutoCapture?: boolean }) => Promise<void>;
  onAddMemory: (
    category: MemoryCategory,
    content: string,
    importance: 'normal' | 'high'
  ) => Promise<void>;
  onUpdateMemory: (
    id: string,
    patch: Partial<Pick<MemoryItem, 'category' | 'content' | 'importance' | 'pinned'>>
  ) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
}

const CATEGORIES: MemoryCategory[] = ['preference', 'fact', 'contact', 'routine', 'project'];

export const PersonalMemoryView: React.FC<MemoryProps> = ({
  userId,
  memories,
  memoryEnabled,
  memoryAutoCapture,
  onToggleMemorySetting,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
}) => {
  const [vaultTab, setVaultTab] = useState<'personal' | 'knowledge'>('personal');
  const [filter, setFilter] = useState<'all' | MemoryCategory>('all');
  const [search, setSearch] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('preference');
  const [importance, setImportance] = useState<'normal' | 'high'>('normal');
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<MemoryCategory>('fact');
  const [editImportance, setEditImportance] = useState<'normal' | 'high'>('normal');
  const [savingEdit, setSavingEdit] = useState(false);

  const [knowledgeEntries, setKnowledgeEntries] = useState<KnowledgeCacheEntry[]>(() =>
    loadKnowledgeCache(userId)
  );
  const [knowledgeSearch, setKnowledgeSearch] = useState('');
  const [promotedIds, setPromotedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setKnowledgeEntries(loadKnowledgeCache(userId));
    return subscribeKnowledgeCacheUpdates(() => {
      setKnowledgeEntries(loadKnowledgeCache(userId));
    });
  }, [userId]);

  const filtered = memories.filter((m) => {
    const matchesCat = filter === 'all' || m.category === filter;
    const matchesSearch = m.content.toLowerCase().includes(search.toLowerCase());
    return matchesCat && matchesSearch;
  });

  const filteredKnowledge = knowledgeEntries.filter((entry) => {
    const q = knowledgeSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.question.toLowerCase().includes(q) ||
      entry.answer.toLowerCase().includes(q) ||
      entry.sourceLabel.toLowerCase().includes(q)
    );
  });

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || submitting) return;
    setSubmitting(true);
    await onAddMemory(category, content.trim(), importance);
    setContent('');
    setSubmitting(false);
  };

  const startEdit = (mem: MemoryItem) => {
    setEditingId(mem.id);
    setEditContent(mem.content);
    setEditCategory(mem.category);
    setEditImportance(mem.importance);
  };

  const handleSaveEdit = async (id: string) => {
    if (!editContent.trim() || savingEdit) return;
    setSavingEdit(true);
    await onUpdateMemory(id, {
      content: editContent.trim(),
      category: editCategory,
      importance: editImportance,
    });
    setSavingEdit(false);
    setEditingId(null);
  };

  const handlePromoteKnowledge = async (entry: KnowledgeCacheEntry) => {
    const formatted = `${entry.question} -> ${entry.answer}`.slice(0, 950);
    await onAddMemory('fact', formatted, 'normal');
    setPromotedIds((prev) => ({ ...prev, [entry.id]: true }));
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
              Personal Memory Vault
            </h1>
            <p className="mt-1 text-sm text-[#91A5BE]">
              Long-term personal memories and zero-token learned knowledge PLUTO recalls without spending API quota.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onToggleMemorySetting({ memoryEnabled: !memoryEnabled })}
              className={`px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                memoryEnabled
                  ? 'bg-[#14243A] border-[#22C55E]/40 text-[#22C55E]'
                  : 'bg-[#080D18] border-[#EF4444]/35 text-[#FCA5A5]'
              }`}
            >
              {memoryEnabled ? 'Memory: Active' : 'Memory: Disabled'}
            </button>

            <button
              type="button"
              onClick={() => onToggleMemorySetting({ memoryAutoCapture: !memoryAutoCapture })}
              disabled={!memoryEnabled}
              className={`px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                memoryAutoCapture && memoryEnabled
                  ? 'bg-[#14243A] border-[#00D9FF]/35 text-[#75ECFF]'
                  : 'bg-[#080D18] border-[#00D9FF]/15 text-[#91A5BE]'
              }`}
            >
              {memoryAutoCapture ? 'Auto-Capture: On' : 'Auto-Capture: Off'}
            </button>
          </div>
        </div>

        {/* Section Switcher */}
        <div className="inline-flex items-center gap-1 p-1 bg-[#101A2B] border border-[#00D9FF]/15 rounded-xl">
          <button
            type="button"
            onClick={() => setVaultTab('personal')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              vaultTab === 'personal'
                ? 'bg-[#14243A] text-[#75ECFF]'
                : 'text-[#91A5BE] hover:text-[#F3F8FF]'
            }`}
          >
            <Brain className="w-3.5 h-3.5" />
            Personal Memories ({memories.length})
          </button>
          <button
            type="button"
            onClick={() => setVaultTab('knowledge')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              vaultTab === 'knowledge'
                ? 'bg-[#14243A] text-[#75ECFF]'
                : 'text-[#91A5BE] hover:text-[#F3F8FF]'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Learned Knowledge · 0-Token ({knowledgeEntries.length})
          </button>
        </div>

        {!memoryEnabled && (
          <div className="rounded-xl border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-4 py-3 text-xs text-[#FDE68A]">
            Personal memory recall and automatic capture are paused. Re-enable Memory above anytime—your existing entries remain safely editable below.
          </div>
        )}

        {vaultTab === 'personal' ? (
          <>

        {/* Add Memory Form */}
        <form onSubmit={handleAdd} className="jarvis-surface rounded-2xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MemoryCategory)}
              aria-label="Memory category"
              className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF] capitalize focus:outline-none focus:border-[#00D9FF]"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={importance}
              onChange={(e) => setImportance(e.target.value as 'normal' | 'high')}
              aria-label="Memory importance"
              className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            >
              <option value="normal">Standard Priority</option>
              <option value="high">High Priority</option>
            </select>

            <input
              type="text"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Add a fact, preference, or routine for PLUTO to remember…"
              className="flex-1 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3.5 py-2 text-sm text-[#F3F8FF] placeholder-[#91A5BE]/60 focus:outline-none focus:border-[#00D9FF]"
            />

            <button
              type="submit"
              disabled={!content.trim() || submitting}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Store Memory
            </button>
          </div>
        </form>

        {/* Filter & Search */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#101A2B] border border-[#00D9FF]/15 rounded-xl overflow-x-auto">
            {(['all', ...CATEGORIES] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setFilter(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap cursor-pointer ${
                  filter === cat
                    ? 'bg-[#14243A] text-[#75ECFF]'
                    : 'text-[#91A5BE] hover:text-[#F3F8FF]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="relative sm:w-60">
            <Search className="w-3.5 h-3.5 text-[#91A5BE] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter memories…"
              className="w-full jarvis-surface rounded-xl pl-8 pr-3 py-2 text-xs text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
          </div>
        </div>

        {/* Memory List */}
        {filtered.length === 0 ? (
          <div className="jarvis-surface rounded-2xl p-8 text-center space-y-2">
            <Brain className="w-8 h-8 text-[#00D9FF]/60 mx-auto" />
            <p className="text-sm text-[#F3F8FF] font-medium">No memories recorded</p>
            <p className="text-xs text-[#91A5BE]">
              Add one above or tell PLUTO "Remember that…" during a conversation.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#00D9FF]/12 jarvis-surface rounded-2xl overflow-hidden">
            {filtered.map((mem) => {
              const isEditing = editingId === mem.id;
              return (
                <div key={mem.id} className="p-4 flex items-start justify-between gap-4">
                  {isEditing ? (
                    <div className="flex-1 space-y-2.5">
                      <div className="flex flex-wrap gap-2">
                        <select
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value as MemoryCategory)}
                          aria-label="Edit category"
                          className="rounded-lg bg-[#080D18] border border-[#00D9FF]/25 px-2.5 py-1.5 text-xs text-[#F3F8FF] capitalize"
                        >
                          {CATEGORIES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <select
                          value={editImportance}
                          onChange={(e) =>
                            setEditImportance(e.target.value as 'normal' | 'high')
                          }
                          aria-label="Edit priority"
                          className="rounded-lg bg-[#080D18] border border-[#00D9FF]/25 px-2.5 py-1.5 text-xs text-[#F3F8FF]"
                        >
                          <option value="normal">Standard Priority</option>
                          <option value="high">High Priority</option>
                        </select>
                      </div>
                      <input
                        type="text"
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        className="w-full rounded-xl bg-[#080D18] border border-[#00D9FF]/30 px-3 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(mem.id)}
                          disabled={!editContent.trim() || savingEdit}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                        >
                          <Check className="w-3.5 h-3.5" />
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#080D18] border border-[#00D9FF]/20 text-xs text-[#91A5BE] hover:text-[#F3F8FF] cursor-pointer whitespace-nowrap"
                        >
                          <X className="w-3.5 h-3.5" />
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 text-xs text-[#91A5BE]">
                          <span className="capitalize text-[#00D9FF] font-medium">
                            {mem.category}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{mem.source === 'auto' ? 'Auto-captured' : 'Manual'}</span>
                          {mem.importance === 'high' && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#F59E0B]">High priority</span>
                            </>
                          )}
                        </div>
                        <p className="text-sm text-[#F3F8FF] leading-relaxed">{mem.content}</p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEdit(mem)}
                          aria-label="Edit memory"
                          className="p-2 rounded-lg text-[#91A5BE] hover:text-[#75ECFF] transition-colors cursor-pointer"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateMemory(mem.id, { pinned: !mem.pinned })}
                          aria-label={mem.pinned ? 'Unpin memory' : 'Pin memory'}
                          className={`p-2 rounded-lg transition-colors cursor-pointer ${
                            mem.pinned
                              ? 'text-[#00D9FF] bg-[#14243A]'
                              : 'text-[#91A5BE] hover:text-[#F3F8FF]'
                          }`}
                        >
                          <Pin className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteMemory(mem.id)}
                          aria-label="Delete memory"
                          className="p-2 rounded-lg text-[#91A5BE] hover:text-[#EF4444] transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
          </>
        ) : (
          <div className="space-y-4">
            <div className="jarvis-surface rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-[#00D9FF] mt-0.5 shrink-0" />
                <p className="text-xs text-[#91A5BE] leading-relaxed">
                  Factual answers and public knowledge lookups PLUTO has already learned are saved here locally. Repeat questions answer instantly at 0 API tokens.
                </p>
              </div>
              {knowledgeEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearKnowledgeCache(userId)}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#080D18] border border-[#EF4444]/30 text-xs text-[#FCA5A5] hover:bg-[#EF4444]/10 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Cache
                </button>
              )}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#91A5BE] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={knowledgeSearch}
                onChange={(e) => setKnowledgeSearch(e.target.value)}
                placeholder="Search learned facts, definitions, or Wikipedia knowledge…"
                className="w-full jarvis-surface rounded-xl pl-9 pr-3.5 py-2.5 text-xs text-[#F3F8FF] placeholder-[#91A5BE]/60 focus:outline-none focus:border-[#00D9FF]"
              />
            </div>

            {filteredKnowledge.length === 0 ? (
              <div className="jarvis-surface rounded-2xl p-8 text-center space-y-2">
                <BookOpen className="w-8 h-8 text-[#00D9FF]/60 mx-auto" />
                <p className="text-sm text-[#F3F8FF] font-medium">
                  {knowledgeEntries.length === 0
                    ? 'No cached knowledge yet'
                    : 'No matching cached knowledge'}
                </p>
                <p className="text-xs text-[#91A5BE]">
                  Ask PLUTO a factual question, definition, or topic lookup—future repeat queries will reuse the stored answer for 0 tokens.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#00D9FF]/12 jarvis-surface rounded-2xl overflow-hidden">
                {filteredKnowledge.map((entry) => {
                  const isPromoted = Boolean(promotedIds[entry.id]);
                  const safeUri =
                    entry.sourceUri && /^https?:\/\//i.test(entry.sourceUri)
                      ? entry.sourceUri
                      : undefined;
                  return (
                    <div key={entry.id} className="p-4 flex items-start justify-between gap-4">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#91A5BE]">
                          <span className="text-[#00D9FF] font-medium">
                            {entry.sourceLabel}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#22C55E]">
                            Used {entry.hitCount}x · 0 tokens
                          </span>
                          {safeUri && (
                            <>
                              <span aria-hidden="true">·</span>
                              <a
                                href={safeUri}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[#75ECFF] hover:underline"
                              >
                                Source
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </>
                          )}
                        </div>
                        <p className="text-xs font-medium text-[#91A5BE]">
                          Q: {entry.question}
                        </p>
                        <p className="text-sm text-[#F3F8FF] leading-relaxed">
                          {entry.answer}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handlePromoteKnowledge(entry)}
                          disabled={isPromoted}
                          title="Save to Personal Memory Vault"
                          aria-label="Save to Personal Memory Vault"
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            isPromoted
                              ? 'bg-[#22C55E]/15 text-[#22C55E]'
                              : 'bg-[#14243A] text-[#75ECFF] hover:bg-[#1B3150]'
                          }`}
                        >
                          {isPromoted ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              Saved
                            </>
                          ) : (
                            <>
                              <BookmarkPlus className="w-3.5 h-3.5" />
                              Save to Memory
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteKnowledgeCacheEntry(userId, entry.id)}
                          aria-label="Delete cached knowledge"
                          className="p-2 rounded-lg text-[#91A5BE] hover:text-[#EF4444] transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

interface TasksProps {
  tasks: TaskItem[];
  onCreateTask: (input: {
    title: string;
    description?: string;
    priority?: 'low' | 'medium' | 'high';
    targetPlatform?: 'web' | 'desktop' | 'mobile' | 'smart_home';
    steps?: string[];
  }) => Promise<void>;
  onUpdateStatus: (id: string, status: TaskStatus) => Promise<void>;
  onDeleteTask: (id: string) => Promise<void>;
}

export const TaskManagerView: React.FC<TasksProps> = ({
  tasks,
  onCreateTask,
  onUpdateStatus,
  onDeleteTask,
}) => {
  const [statusFilter, setStatusFilter] = useState<'all' | TaskStatus>('all');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high'>('medium');
  const [platform, setPlatform] = useState<'web' | 'desktop' | 'mobile' | 'smart_home'>('web');
  const [stepsText, setStepsText] = useState('');

  const filtered = tasks.filter(
    (t) => statusFilter === 'all' || t.status === statusFilter
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const steps = stepsText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 10);

    await onCreateTask({
      title: title.trim(),
      description: description.trim(),
      priority,
      targetPlatform: platform,
      steps,
    });
    setTitle('');
    setDescription('');
    setStepsText('');
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
            Task & Automation Manager
          </h1>
          <p className="mt-1 text-sm text-[#91A5BE]">
            Multi-step plans, reminders, and cross-device execution approvals.
          </p>
        </div>

        {/* Create Task */}
        <form onSubmit={handleSubmit} className="jarvis-surface rounded-2xl p-5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Task or automation title…"
              className="sm:col-span-2 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3.5 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'low' | 'medium' | 'high')}
                aria-label="Priority"
                className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-2.5 py-2 text-xs text-[#F3F8FF] focus:outline-none"
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
              <select
                value={platform}
                onChange={(e) =>
                  setPlatform(
                    e.target.value as 'web' | 'desktop' | 'mobile' | 'smart_home'
                  )
                }
                aria-label="Target platform"
                className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-2.5 py-2 text-xs text-[#F3F8FF] focus:outline-none"
              >
                <option value="web">Web</option>
                <option value="desktop">Desktop</option>
                <option value="mobile">Mobile</option>
                <option value="smart_home">Smart Home</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Context or objective (optional)"
              className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3.5 py-2 text-xs text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
            <textarea
              rows={2}
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
              placeholder="Execution steps, one per line (optional)"
              className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3.5 py-2 text-xs text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={!title.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-50 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create Task
            </button>
          </div>
        </form>

        {/* Status Filter */}
        <div className="flex items-center gap-1 p-1 bg-[#101A2B] border border-[#00D9FF]/15 rounded-xl overflow-x-auto">
          {(
            ['all', 'awaiting_approval', 'pending', 'in_progress', 'completed'] as const
          ).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap cursor-pointer ${
                statusFilter === st
                  ? 'bg-[#14243A] text-[#75ECFF]'
                  : 'text-[#91A5BE] hover:text-[#F3F8FF]'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>

        {/* Tasks List */}
        {filtered.length === 0 ? (
          <div className="jarvis-surface rounded-2xl p-8 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-[#00D9FF]/60 mx-auto" />
            <p className="text-sm text-[#F3F8FF] font-medium">No tasks in this view</p>
            <p className="text-xs text-[#91A5BE]">
              Ask PLUTO to plan a multi-step workflow or add a task above.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((task) => {
              const isTerminal = task.status === 'completed' || task.status === 'rejected';
              return (
                <div key={task.id} className="jarvis-surface rounded-2xl p-4 space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#91A5BE]">
                        <span
                          className={
                            task.status === 'completed'
                              ? 'text-[#22C55E] font-medium'
                              : task.status === 'awaiting_approval'
                              ? 'text-[#F59E0B] font-medium'
                              : task.status === 'rejected'
                              ? 'text-[#EF4444] font-medium'
                              : 'text-[#00D9FF] font-medium'
                          }
                        >
                          {task.status.replace('_', ' ')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{task.priority} priority</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{task.targetPlatform.replace('_', ' ')}</span>
                      </div>
                      <h3 className="text-sm font-semibold text-[#F3F8FF]">{task.title}</h3>
                      {task.description && (
                        <p className="text-xs text-[#91A5BE]">{task.description}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {task.status === 'awaiting_approval' && (
                        <>
                          <button
                            type="button"
                            onClick={() => onUpdateStatus(task.id, 'in_progress')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#22C55E]/15 text-[#22C55E] hover:bg-[#22C55E]/25 text-xs font-medium cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => onUpdateStatus(task.id, 'rejected')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EF4444]/15 text-[#EF4444] hover:bg-[#EF4444]/25 text-xs font-medium cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            Deny
                          </button>
                        </>
                      )}
                      {!isTerminal && task.status !== 'awaiting_approval' && (
                        <button
                          type="button"
                          onClick={() => onUpdateStatus(task.id, 'completed')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#00D9FF]/15 text-[#75ECFF] hover:bg-[#00D9FF]/25 text-xs font-medium cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Complete
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteTask(task.id)}
                        aria-label="Delete task"
                        className="p-1.5 rounded-lg text-[#91A5BE] hover:text-[#EF4444] cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {task.steps && task.steps.length > 0 && (
                    <ol className="pt-2 border-t border-[#00D9FF]/10 space-y-1 text-xs text-[#91A5BE] list-decimal list-inside">
                      {task.steps.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ol>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
