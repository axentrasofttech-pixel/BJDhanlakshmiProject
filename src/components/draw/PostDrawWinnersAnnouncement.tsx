import React, { useState, useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  Trophy,
  Crown,
  Sparkles,
  Award,
  Store,
  Ticket,
  Search,
  Layers,
  List,
  LayoutGrid,
  RotateCcw,
  ArrowLeft,
  Printer,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Gift,
  ExternalLink,
  ShieldCheck,
  History,
  AlertCircle,
  Download
} from 'lucide-react';
import Confetti from './Confetti';
import { exportToExcel, buildExportFilename } from '../../utils/excelExport';
import { sortWinnersForDisplay } from '../../utils/prizeDisplayOrder';
import { levelLabel } from '../../utils/levelLabels';
import { countNoun } from '../../utils/plural';

export interface WinnerItem {
  id?: number;
  reveal_order?: number;
  customer_id?: number;
  customer_name: string;
  customer_mobile?: string;
  coupon_id: string;
  prize_id?: number;
  prize_name: string;
  prize_tier?: number;
  prize_image?: string | null;
  loan_number?: string | null;
  retailer_id?: number;
  shop_name?: string;
  retailer_city?: string;
  location_name?: string;
  draw_level?: string;
  won_at?: string;
}

export interface PostDrawWinnersAnnouncementProps {
  batchId: string;
  drawLevel: string;
  scopeName: string;
  totalWinnersCount: number;
  winners: WinnerItem[];
  onBackToDraws?: () => void;
  onBackToScopes?: () => void;
  onRevertDraw?: () => void;
  showConfetti?: boolean;
  onOpenHistory?: () => void;
  isHistoricalView?: boolean;
  onBackToHistory?: () => void;
  completedAt?: string;
  isLatestCompleted?: boolean;
  candidatesHash?: string | null;
  winnersHash?: string | null;
}

export default function PostDrawWinnersAnnouncement({
  batchId,
  drawLevel,
  scopeName,
  totalWinnersCount,
  winners: winnersProp,
  onBackToDraws,
  onBackToScopes,
  onRevertDraw,
  showConfetti = true,
  onOpenHistory,
  isHistoricalView = false,
  onBackToHistory,
  completedAt,
  isLatestCompleted = false,
  candidatesHash = null,
  winnersHash = null,
}: PostDrawWinnersAnnouncementProps) {
  // Display order only: prize order, then reveal order; # follows it (stored data unchanged)
  const winners = useMemo(
    () => sortWinnersForDisplay(winnersProp || []).map((w, i) => ({ ...w, reveal_order: i + 1 })),
    [winnersProp]
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'CARDS' | 'GROUPED' | 'TABLE'>('CARDS');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 24;

  // Filter winners based on search query
  const filteredWinners = useMemo(() => {
    if (!searchQuery.trim()) return winners;
    const q = searchQuery.toLowerCase().trim();
    return winners.filter((w) => {
      const matchName = w.customer_name && w.customer_name.toLowerCase().includes(q);
      const matchLoan = w.loan_number && String(w.loan_number).toLowerCase().includes(q);
      const matchCoupon = w.coupon_id && w.coupon_id.toLowerCase().includes(q);
      const matchShop = w.shop_name && w.shop_name.toLowerCase().includes(q);
      const matchPrize = w.prize_name && w.prize_name.toLowerCase().includes(q);
      const matchLoc = (w.location_name || w.retailer_city) &&
        (w.location_name || w.retailer_city || '').toLowerCase().includes(q);
      return Boolean(matchName || matchLoan || matchCoupon || matchShop || matchPrize || matchLoc);
    });
  }, [winners, searchQuery]);

  // Group winners by prize
  const groupedPrizeList = useMemo(() => {
    const groupsMap = new Map<
      number,
      {
        prize_id: number;
        prize_name: string;
        prize_tier?: number;
        prize_image?: string | null;
        winners: WinnerItem[];
      }
    >();

    for (const w of filteredWinners) {
      const pId = w.prize_id ?? 0;
      if (!groupsMap.has(pId)) {
        groupsMap.set(pId, {
          prize_id: pId,
          prize_name: w.prize_name || 'Lucky Draw Prize',
          prize_tier: w.prize_tier,
          prize_image: w.prize_image || null,
          winners: []
        });
      }
      const grp = groupsMap.get(pId)!;
      if (!grp.prize_image && w.prize_image) {
        grp.prize_image = w.prize_image;
      }
      grp.winners.push(w);
    }
    return Array.from(groupsMap.values());
  }, [filteredWinners]);

  // Check if backend data identifies an actual grand-prize winner (Tier 1 prize)
  const grandPrizeWinner = useMemo(() => {
    if (!winners || winners.length === 0) return null;
    // Identified grand-prize: only when backend record has prize_tier === 1 or single-winner draw
    const tierOne = winners.find((w) => w.prize_tier === 1);
    if (tierOne) return tierOne;
    if (winners.length === 1) return winners[0];
    return null;
  }, [winners]);

  // Pagination for cards & table mode
  const totalPages = Math.ceil(filteredWinners.length / pageSize) || 1;
  const paginatedWinners = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredWinners.slice(start, start + pageSize);
  }, [filteredWinners, currentPage, pageSize]);

  const navigate = useNavigate();

  const handleBackToDraws = (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (onBackToDraws) {
      onBackToDraws();
    } else if (onBackToScopes) {
      onBackToScopes();
    } else {
      navigate('/admin/draws?tab=draws');
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const handleExportExcel = async () => {
    if (!winners || winners.length === 0) return;
    try {
      const filename = buildExportFilename('Draw_Batch_Winners', batchId || scopeName);
      const rows = winners.map((w, idx) => [
        w.reveal_order || idx + 1,
        w.customer_name || '—',
        w.customer_mobile || '—',
        w.loan_number || '—',
        w.coupon_id || '—',
        w.prize_name || '—',
        w.shop_name || '—',
        w.location_name || scopeName || '—',
        batchId || '—',
        candidatesHash || '—',
        winnersHash || '—',
      ]);
      await exportToExcel({
        filename,
        sheetName: 'Batch Winners',
        title: `B.J. DHANLAKSHMI MAHAEVENTS — OFFICIAL WINNERS (${scopeName})`,
        subtitle: `Batch ID: ${batchId} | Level: ${levelLabel(drawLevel)} | Candidates SHA-256: ${candidatesHash || '—'} | Winners SHA-256: ${winnersHash || '—'}`,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Winner Name', width: 24 },
          { header: 'Mobile', width: 15, align: 'center' },
          { header: 'Loan Number', width: 18, align: 'center' },
          { header: 'Coupon ID', width: 20, align: 'center' },
          { header: 'Prize Won', width: 22 },
          { header: 'Retailer / Shop', width: 24 },
          { header: 'Location / Scope', width: 20 },
          { header: 'Batch ID', width: 28, align: 'center' },
          { header: 'Candidates Hash (SHA-256)', width: 42 },
          { header: 'Winners Hash (SHA-256)', width: 42 },
        ],
        rows,
      });
    } catch (err: any) {
      alert(err?.message || 'Failed to export batch winners');
    }
  };

  return (
    <>
      <div className="space-y-6 animate-in fade-in duration-500 print:hidden">
        {showConfetti && winners.length > 0 && <Confetti />}

        {/* ══════════════════════════════════════════════════════════════════════════
          1. OFFICIAL CEREMONIAL HEADER & ANNOUNCEMENT BANNER
      ══════════════════════════════════════════════════════════════════════════ */}
        <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-[#0B1F3A] via-[#0F2A4A] to-[#071426] text-white border-2 border-[#C79A3B]/50 shadow-2xl p-6 sm:p-8 lg:p-10">
          {/* Subtle decorative radial gold glow */}
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[600px] h-40 bg-[radial-gradient(ellipse_at_top,_rgba(199,154,59,0.25)_0%,_transparent_70%)] pointer-events-none" />

          {/* Action Bar (Top Right) */}
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-4 mb-6 pb-6 border-b border-white/10">
            <div className="flex items-center gap-2">
              <Link
                to="/admin/draws?tab=draws"
                onClick={handleBackToDraws}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#C79A3B]/20 hover:bg-[#C79A3B]/30 text-[#F5D77F] rounded-xl text-xs font-bold border border-[#C79A3B]/50 transition-all cursor-pointer shadow-xs hover:scale-[1.02] relative z-20"
                title="Return to Draws and conduct lucky draws"
                id="btn-back-to-draws"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Draws</span>
              </Link>

              {isHistoricalView && onBackToHistory && (
                <button
                  type="button"
                  onClick={onBackToHistory}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600/25 hover:bg-blue-600/35 text-blue-200 hover:text-white rounded-xl text-xs font-bold border border-blue-400/40 transition-all cursor-pointer shadow-xs hover:scale-[1.02] relative z-20"
                  title="Return to Draw History batches list"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Draw History</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              {onOpenHistory && (
                <button
                  onClick={onOpenHistory}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-[#C79A3B]/25 to-[#C79A3B]/10 hover:from-[#C79A3B]/35 hover:to-[#C79A3B]/20 text-[#F5D77F] rounded-xl text-xs font-bold border border-[#C79A3B]/50 transition-all cursor-pointer shadow-xs hover:scale-[1.02]"
                  title="Browse and view winners from previous lucky draw batches"
                >
                  <History className="w-3.5 h-3.5 text-[#C79A3B]" />
                  <span>Previous Draws</span>
                </button>
              )}

              <button
                onClick={handleExportExcel}
                disabled={winners.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600/25 hover:bg-emerald-600/35 text-emerald-100 rounded-xl text-xs font-semibold backdrop-blur-xs border border-emerald-400/35 transition-all cursor-pointer shadow-xs hover:scale-[1.02] disabled:opacity-40"
                title="Export Winners Roster to Excel (includes Batch ID & SHA-256 Proof Hashes)"
              >
                <Download className="w-3.5 h-3.5 text-emerald-300" />
                <span>Export Excel</span>
              </button>

              <button
                onClick={handlePrint}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-semibold backdrop-blur-xs border border-white/15 transition-all cursor-pointer shadow-xs hover:scale-[1.02]"
                title="Print Official Winners Roster"
              >
                <Printer className="w-3.5 h-3.5 text-[#C79A3B]" />
                <span>Print Roster</span>
              </button>

              {onRevertDraw && (
                <button
                  onClick={onRevertDraw}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600/30 hover:bg-red-600/40 text-red-200 hover:text-white rounded-xl text-xs font-semibold border border-red-500/40 transition-all cursor-pointer shadow-xs hover:scale-[1.02]"
                  title="Undo and revert this completed draw batch"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Revert Draw</span>
                </button>
              )}
            </div>
          </div>

          {/* Central Logo, Trophy & Announcement Header */}
          <div className="relative z-10 flex flex-col items-center text-center space-y-4 max-w-3xl mx-auto">
            {/* Official Company Logo */}
            <div className="relative">
              <div className="absolute inset-[-20px] bg-[radial-gradient(circle_at_center,_rgba(255,255,255,0.4)_0%,_transparent_70%)] blur-xl rounded-full pointer-events-none" />
              <img
                src="/dhanlakshmiLogo.png"
                alt="B.J. Dhanlakshmi Mahaevents"
                className="relative h-14 sm:h-16 lg:h-20 object-contain drop-shadow-[0_10px_25px_rgba(0,0,0,0.6)]"
              />
            </div>

            {/* Official Announcement Pill & Badges */}
            <div className="inline-flex flex-wrap items-center justify-center gap-2">
              <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#C79A3B]/20 border border-[#C79A3B]/60 text-[#F5D77F] text-xs font-bold uppercase tracking-widest shadow-sm">
                <Sparkles className="w-3.5 h-3.5 text-[#C79A3B]" />
                <span>
                  {isHistoricalView
                    ? `Completed Draw Archives • ${levelLabel(drawLevel)} Level`
                    : `Official Lucky Draw Results • ${levelLabel(drawLevel)} Level`}
                </span>
              </div>
              {isLatestCompleted && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[11px] font-extrabold uppercase tracking-wider shadow-xs">
                  <Crown className="w-3.5 h-3.5 text-[#F5D77F]" />
                  <span>Latest Draw</span>
                </span>
              )}
              {winners.length === 0 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-300 text-[11px] font-extrabold uppercase tracking-wider shadow-xs">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                  <span>Zero Winners Persisted</span>
                </span>
              )}
            </div>

            {/* Main Congratulations / Zero Winners Heading */}
            <div className="space-y-1.5">
              {winners.length > 0 ? (
                <>
                  <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight text-white drop-shadow-md">
                    Congratulations to Our Winners!
                  </h1>
                  <p className="text-sm sm:text-base text-slate-300 font-medium max-w-xl mx-auto">
                    Official prize allocation for <span className="text-[#F5D77F] font-bold">{scopeName}</span>. All {totalWinnersCount} prizes have been allocated to unique eligible participants with verified loan numbers.
                    {completedAt && (
                      <span className="block text-xs text-amber-200/90 font-mono mt-1">
                        Draw completed on {new Date(completedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST
                      </span>
                    )}
                  </p>
                </>
              ) : (
                <>
                  <h1 className="text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight text-white drop-shadow-md">
                    Draw Record: Zero Winners
                  </h1>
                  <p className="text-sm sm:text-base text-slate-300 font-medium max-w-xl mx-auto">
                    Draw record for <span className="text-[#F5D77F] font-bold">{scopeName}</span> has no winning participants in the database.
                    {completedAt && (
                      <span className="block text-xs text-amber-200/90 font-mono mt-1">
                        Batch recorded on {new Date(completedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST
                      </span>
                    )}
                  </p>
                </>
              )}
            </div>

            {/* Key Metric Summary Cards */}
            <div className="w-full grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4">
              <div className="bg-white/5 backdrop-blur-xs rounded-2xl p-3 border border-white/10 text-center">
                <span className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider block">
                  Total Winners
                </span>
                <strong className={`text-2xl font-black block mt-0.5 ${winners.length === 0 ? 'text-amber-400' : 'text-[#F5D77F]'}`}>
                  {winners.length}
                </strong>
              </div>

              <div className="bg-white/5 backdrop-blur-xs rounded-2xl p-3 border border-white/10 text-center">
                <span className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider block">
                  Draw Level
                </span>
                <strong className="text-2xl font-black text-white block mt-0.5">
                  {levelLabel(drawLevel)}
                </strong>
              </div>

              <div className="bg-white/5 backdrop-blur-xs rounded-2xl p-3 border border-white/10 text-center">
                <span className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider block">
                  Territory / Location
                </span>
                <strong className="text-sm sm:text-base font-bold text-white block truncate mt-1.5" title={scopeName}>
                  {scopeName}
                </strong>
              </div>

              <div className="bg-white/5 backdrop-blur-xs rounded-2xl p-3 border border-white/10 text-center">
                <span className="text-[11px] font-semibold text-slate-300 uppercase tracking-wider block">
                  Batch Reference
                </span>
                <strong className="text-xs font-mono font-bold text-[#F5D77F] block truncate mt-2" title={batchId}>
                  {batchId}
                </strong>
              </div>
            </div>
          </div>
        </div>

        {/* 1b. TRUTHFUL ZERO-WINNERS ALERT BOX */}
        {winners.length === 0 && (
          <div className="rounded-2xl bg-amber-50 border-2 border-amber-300 p-6 sm:p-8 text-center space-y-3 shadow-xs">
            <div className="w-12 h-12 rounded-full bg-amber-100 border border-amber-300 text-amber-700 flex items-center justify-center mx-auto">
              <AlertCircle className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-bold text-amber-900">
              No Winners Allocated or Persisted for This Draw Batch
            </h3>
            <p className="text-xs sm:text-sm text-amber-800 max-w-xl mx-auto leading-relaxed">
              The database currently contains 0 winner records for batch reference <span className="font-mono font-bold">{batchId}</span>. This occurs if the draw had no eligible participants, if prize inventory was not allocated, or if an isolated test run was cleaned up without retaining winner rows.
            </p>
            <div className="pt-2">
              <Link
                to="/admin/draws?tab=draws"
                onClick={handleBackToDraws}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#0B1F3A] hover:bg-[#1557B0] text-[#F5D77F] rounded-xl text-xs font-bold border border-[#C79A3B]/40 transition shadow-xs cursor-pointer relative z-20"
                id="btn-return-to-draws-zero-winners"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Return to Draws</span>
              </Link>
            </div>
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════════════
          2. GRAND PRIZE SPOTLIGHT (Only When Actual Backend Data Identifies One)
      ══════════════════════════════════════════════════════════════════════════ */}
        {grandPrizeWinner && winners.length > 0 && (grandPrizeWinner.prize_tier === 1 || totalWinnersCount === 1) && (
          <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-amber-50 via-white to-amber-50/60 border-2 border-[#C79A3B] shadow-lg p-6 sm:p-8">
            <div className="absolute -right-4 -bottom-4 text-[#C79A3B]/10 pointer-events-none select-none">
              <Crown className="w-48 h-48" />
            </div>

            <div className="relative z-10 flex flex-col md:flex-row items-center justify-between gap-6">
              {/* Left: Crown Badge & Winner Identity */}
              <div className="space-y-4 max-w-xl text-center md:text-left">
                <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-gradient-to-r from-[#0B1F3A] to-[#1557B0] text-[#F5D77F] text-xs font-black uppercase tracking-wider shadow-sm">
                  <Crown className="w-4 h-4 text-[#C79A3B]" />
                  <span>
                    Grand Prize Winner • Rank #{grandPrizeWinner.reveal_order || 1}
                  </span>
                </div>

                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500 block">
                    Congratulations To
                  </span>
                  <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black text-[#0B1F3A] tracking-tight mt-0.5">
                    {grandPrizeWinner.customer_name}
                  </h2>
                  {grandPrizeWinner.customer_mobile && (
                    <p className="text-xs text-slate-500 font-mono mt-1">
                      Registered Mobile: {grandPrizeWinner.customer_mobile}
                    </p>
                  )}
                </div>

                {/* Badges Row: Loan Number, Location, Shop */}
                <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 pt-1">
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold font-mono">
                    <span>Loan No:</span>
                    <span
                      className="truncate max-w-[220px]"
                      title={grandPrizeWinner.loan_number ? String(grandPrizeWinner.loan_number).trim() : undefined}
                    >
                      {grandPrizeWinner.loan_number && String(grandPrizeWinner.loan_number).trim()
                        ? String(grandPrizeWinner.loan_number).trim()
                        : 'Not Available'}
                    </span>
                  </div>

                  {grandPrizeWinner.shop_name && (
                    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium">
                      <Store className="w-3.5 h-3.5 text-slate-500" />
                      <span className="truncate max-w-[200px]" title={grandPrizeWinner.shop_name}>
                        {grandPrizeWinner.shop_name}
                      </span>
                    </div>
                  )}

                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#1557B0]/10 border border-[#1557B0]/30 text-[#1557B0] text-xs font-bold font-mono">
                    <Ticket className="w-3.5 h-3.5" />
                    <span>{grandPrizeWinner.coupon_id}</span>
                  </div>
                </div>
              </div>

              {/* Right: Prize Award Presentation Card */}
              <div className="w-full md:w-auto shrink-0 bg-gradient-to-br from-[#0B1F3A] to-[#162B4D] text-white p-5 sm:p-6 rounded-2xl border-2 border-[#C79A3B] shadow-xl text-center flex flex-col items-center justify-center min-w-[260px] max-w-[320px]">
                <div className="w-12 h-12 rounded-xl bg-[#C79A3B]/20 text-[#C79A3B] flex items-center justify-center mb-3">
                  <Trophy className="w-7 h-7 text-[#F5D77F]" />
                </div>

                <span className="text-[11px] font-bold text-[#F5D77F] uppercase tracking-wider block">
                  Grand Prize Awarded
                </span>
                <h3 className="text-xl sm:text-2xl font-black text-white mt-1 leading-snug">
                  {grandPrizeWinner.prize_name}
                </h3>

                {grandPrizeWinner.prize_image ? (
                  <div className="mt-3 w-40 h-28 flex items-center justify-center bg-white/5 rounded-xl p-2 border border-white/10">
                    <img
                      src={grandPrizeWinner.prize_image}
                      alt={grandPrizeWinner.prize_name}
                      className="max-h-full max-w-full object-contain drop-shadow-md"
                    />
                  </div>
                ) : (
                  <div className="mt-3 w-40 h-24 flex items-center justify-center bg-white/5 rounded-xl p-2 border border-white/10 text-[#C79A3B]">
                    <Gift className="w-12 h-12" />
                  </div>
                )}

                <div className="mt-3 pt-3 border-t border-white/15 w-full flex items-center justify-between text-[11px] text-slate-300">
                  <span>Verified Draw</span>
                  <span className="text-emerald-400 font-bold flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Awarded</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════════════
          3. CONTROLS BAR: SEARCH FILTER & VIEW SWITCHER
      ══════════════════════════════════════════════════════════════════════════ */}
        <div className="rounded-2xl bg-white border border-slate-200 shadow-xs p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          {/* Search Input */}
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Search winners by name, loan no, coupon, location or prize..."
              className="w-full pl-9 pr-9 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-[#0B1F3A] placeholder-slate-400 focus:outline-none focus:border-[#1557B0] focus:bg-white transition"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>

          {/* View Mode Switcher */}
          <div className="flex items-center gap-1.5 self-end md:self-auto bg-slate-100 p-1 rounded-xl">
            <button
              onClick={() => setViewMode('CARDS')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${viewMode === 'CARDS'
                  ? 'bg-white text-[#0B1F3A] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <LayoutGrid className="w-3.5 h-3.5 text-[#1557B0]" />
              <span>Winner Cards ({filteredWinners.length})</span>
            </button>

            <button
              onClick={() => setViewMode('GROUPED')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${viewMode === 'GROUPED'
                  ? 'bg-white text-[#0B1F3A] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <Layers className="w-3.5 h-3.5 text-[#C79A3B]" />
              <span>Grouped by Prize ({groupedPrizeList.length})</span>
            </button>

            <button
              onClick={() => setViewMode('TABLE')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${viewMode === 'TABLE'
                  ? 'bg-white text-[#0B1F3A] shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <List className="w-3.5 h-3.5 text-slate-600" />
              <span>Roster Table</span>
            </button>
          </div>
        </div>

        {/* ══════════════════════════════════════════════════════════════════════════
          4. ALL WINNER CARDS GRID (PRIMARY PRESENTATION)
      ══════════════════════════════════════════════════════════════════════════ */}
        {viewMode === 'CARDS' && (
          <div className="space-y-6">
            {filteredWinners.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-slate-500">
                {searchQuery
                  ? `No winners found matching "${searchQuery}".`
                  : 'No winner records found for this draw.'}
              </div>
            ) : (
              <>
                {/* Responsive Cards Grid: 3 cols on XL, 2 on MD, 1 on Mobile */}
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                  {paginatedWinners.map((w, idx) => (
                    <WinnerCard
                      key={w.id || idx}
                      winner={w}
                      fallbackRank={(currentPage - 1) * pageSize + idx + 1}
                      scopeName={scopeName}
                      drawLevel={drawLevel}
                    />
                  ))}
                </div>

                {/* Pagination Controls */}
                {totalPages > 1 && (
                  <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white px-5 py-3.5 rounded-2xl border border-slate-200 shadow-xs">
                    <span className="text-xs text-slate-500">
                      Showing {(currentPage - 1) * pageSize + 1} to{' '}
                      {Math.min(currentPage * pageSize, filteredWinners.length)} of{' '}
                      {countNoun(filteredWinners.length, 'Winner', 'Winners')}
                    </span>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        disabled={currentPage === 1}
                        className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <span className="text-xs font-bold text-[#0B1F3A] px-2">
                        Page {currentPage} of {totalPages}
                      </span>
                      <button
                        onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                        disabled={currentPage === totalPages}
                        className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ── MODE 2: GROUPED BY PRIZE ── */}
        {viewMode === 'GROUPED' && (
          <div className="space-y-6">
            {groupedPrizeList.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-slate-500">
                {searchQuery
                  ? `No winners found matching "${searchQuery}".`
                  : 'No winner records found for this draw.'}
              </div>
            ) : (
              groupedPrizeList.map((group) => (
                <div
                  key={group.prize_id}
                  className="overflow-hidden rounded-3xl bg-white border border-slate-200 shadow-sm"
                >
                  {/* Prize Group Header */}
                  <div className="p-4 sm:p-5 bg-gradient-to-r from-slate-50 via-white to-amber-50/40 border-b border-slate-200 flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-12 h-12 rounded-2xl bg-[#0B1F3A] text-[#F5D77F] flex items-center justify-center font-black shadow-xs">
                        {group.prize_tier === 1 ? (
                          <Crown className="w-6 h-6 text-[#C79A3B]" />
                        ) : (
                          <Gift className="w-6 h-6 text-[#C79A3B]" />
                        )}
                      </div>
                      <div>
                        <h4 className="text-base sm:text-lg font-black text-[#0B1F3A] flex items-center gap-2">
                          <span>{group.prize_name}</span>
                          {group.prize_tier && (
                            <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${group.prize_tier === 1 ? 'bg-[#C79A3B] text-[#0B1F3A]' : 'bg-[#1557B0] text-white'
                              }`}>
                              {group.prize_tier === 1 ? 'Grand Prize' : `Tier ${group.prize_tier}`}
                            </span>
                          )}
                        </h4>
                        <span className="text-xs text-slate-500">
                          {group.winners.length} {group.winners.length === 1 ? 'Winner' : 'Winners'} Allocated
                        </span>
                      </div>
                    </div>

                    <span className="px-3.5 py-1 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-full text-xs font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Allocated & Verified</span>
                    </span>
                  </div>

                  {/* Winners Grid */}
                  <div className="p-4 sm:p-6 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                    {group.winners.map((w, idx) => (
                      <WinnerCard
                        key={w.id || idx}
                        winner={w}
                        fallbackRank={w.reveal_order || idx + 1}
                        scopeName={scopeName}
                        drawLevel={drawLevel}
                      />
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* ── MODE 3: OFFICIAL TABLE ROSTER ── */}
        {viewMode === 'TABLE' && (
          <div className="overflow-hidden rounded-2xl bg-white border border-slate-200 shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0B1F3A] text-white uppercase text-[11px] tracking-wider font-bold">
                  <tr>
                    <th className="py-3 px-4 w-12 text-center">Rank</th>
                    <th className="py-3 px-4">Winner Name</th>
                    <th className="py-3 px-4">Prize Won</th>
                    <th className="py-3 px-4">Loan Number</th>
                    <th className="py-3 px-4">Location</th>
                    <th className="py-3 px-4">Coupon ID</th>
                    <th className="py-3 px-4">Dealer / Shop</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredWinners.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="text-center py-12 text-slate-500">
                        {searchQuery
                          ? `No winners found matching "${searchQuery}".`
                          : 'No winner records found for this draw.'}
                      </td>
                    </tr>
                  ) : (
                    filteredWinners.map((w, idx) => {
                      const hasLoan = Boolean(w.loan_number && String(w.loan_number).trim());
                      return (
                        <tr key={w.id || idx} className="hover:bg-slate-50/80 transition">
                          <td className="py-3 px-4 text-center font-mono font-bold text-slate-700">
                            #{w.reveal_order || idx + 1}
                          </td>
                          <td className="py-3 px-4 font-bold text-[#0B1F3A]">
                            <div>{w.customer_name}</div>
                            {w.customer_mobile && (
                              <span className="text-[11px] font-mono text-slate-400 font-normal">
                                {w.customer_mobile}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-bold text-[#0B1F3A]">
                            <div className="flex items-center gap-1.5">
                              <Award className="w-3.5 h-3.5 text-[#C79A3B] shrink-0" />
                              <span>{w.prize_name}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono font-bold">
                            <span
                              className={`px-2 py-0.5 rounded border inline-block text-[11px] ${hasLoan
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-slate-100 text-slate-500 border-slate-200'
                                }`}
                            >
                              {hasLoan ? String(w.loan_number).trim() : 'Not Available'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-slate-700 font-medium">
                            {w.location_name || w.retailer_city || scopeName}
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-[#1557B0]">
                            {w.coupon_id}
                          </td>
                          <td className="py-3 px-4 text-slate-600 truncate max-w-[180px]" title={w.shop_name}>
                            {w.shop_name || '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* ══════════════════════════════════════════════════════════════════════════
          OFFICIAL PRINTABLE WINNERS ROSTER (Only visible when printing)
      ══════════════════════════════════════════════════════════════════════════ */}
      <div id="winner-roster-print-area" className="hidden print:block p-8 bg-white text-black">
        {/* Header with Dhanlakshmi Branding */}
        <div className="border-b-2 border-slate-900 pb-4 mb-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <img
                src="/dhanlakshmiLogo.png"
                alt="B.J. Dhanlakshmi Mahaevents"
                className="h-14 object-contain"
              />
              <div>
                <h1 className="text-xl font-black tracking-tight text-slate-950 uppercase">
                  B.J. Dhanlakshmi Mahaevents
                </h1>
                <p className="text-xs text-slate-600 font-semibold tracking-wider uppercase">
                  Official Lucky Draw Winners Roster
                </p>
              </div>
            </div>
            <div className="text-right">
              <span className="inline-block px-3 py-1 bg-slate-900 text-white font-black text-xs uppercase tracking-wider rounded">
                {levelLabel(drawLevel)} Level Draw
              </span>
              <p className="text-[11px] font-mono text-slate-600 mt-1">Batch ID: {batchId}</p>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-200 grid grid-cols-3 gap-4 text-xs">
            <div>
              <span className="text-slate-500 block">Territory / Scope:</span>
              <strong className="text-slate-900 text-sm font-black">{scopeName}</strong>
            </div>
            <div>
              <span className="text-slate-500 block">Draw Date & Time:</span>
              <strong className="text-slate-900">
                {completedAt
                  ? new Date(completedAt).toLocaleString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })
                  : new Date().toLocaleString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
              </strong>
            </div>
            <div className="text-right">
              <span className="text-slate-500 block">Total Allocated Winners:</span>
              <strong className="text-slate-950 text-sm font-black">
                {winners.length} {winners.length === 1 ? 'Winner' : 'Winners'}
              </strong>
            </div>
          </div>
          {(candidatesHash || winnersHash) && (
            <div className="mt-3 pt-2 border-t border-slate-200 text-[10px] font-mono text-slate-600 space-y-0.5 break-all">
              {candidatesHash && <div><strong>Candidates SHA-256:</strong> {candidatesHash}</div>}
              {winnersHash && <div><strong>Winners SHA-256:</strong> {winnersHash}</div>}
            </div>
          )}
        </div>

        {/* Winners Table */}
        {winners.length === 0 ? (
          <div className="p-8 text-center border-2 border-dashed border-slate-300 rounded-xl my-8">
            <p className="text-sm font-bold text-slate-700">Official Notice</p>
            <p className="text-xs text-slate-500 mt-1">
              No winners recorded for this lucky draw batch.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b-2 border-slate-900 bg-slate-100 font-black text-slate-900">
                <th className="py-2.5 px-3 w-12 text-center">#</th>
                <th className="py-2.5 px-3">Winner Name</th>
                <th className="py-2.5 px-3 text-center">Loan Number</th>
                <th className="py-2.5 px-3">Location / City</th>
                <th className="py-2.5 px-3">Prize Won</th>
                <th className="py-2.5 px-3 font-mono">Coupon ID</th>
                <th className="py-2.5 px-3">Retailer / Store</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {winners.map((w, idx) => {
                const rank = w.reveal_order || idx + 1;
                const hasLoan = Boolean(w.loan_number && String(w.loan_number).trim());
                const loanVal = hasLoan ? String(w.loan_number).trim() : 'N/A';
                const locVal = w.location_name || w.retailer_city || scopeName;

                return (
                  <tr key={w.id || idx} className="break-inside-avoid">
                    <td className="py-2 px-3 text-center font-mono font-bold text-slate-700">
                      {rank}
                    </td>
                    <td className="py-2 px-3 font-bold text-slate-900">
                      {w.customer_name}
                      {w.customer_mobile ? (
                        <span className="block text-[10px] text-slate-500 font-normal font-mono">
                          {w.customer_mobile}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2 px-3 text-center font-mono font-semibold text-slate-900">
                      {loanVal}
                    </td>
                    <td className="py-2 px-3 text-slate-800">
                      {locVal}
                    </td>
                    <td className="py-2 px-3 font-bold text-slate-950">
                      {w.prize_name}
                    </td>
                    <td className="py-2 px-3 font-mono font-bold text-slate-900">
                      {w.coupon_id}
                    </td>
                    <td className="py-2 px-3 text-slate-700">
                      {w.shop_name || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {/* Print Footer / Signoff */}
        <div className="mt-8 pt-6 border-t border-slate-300 flex justify-between items-end text-[10px] text-slate-500">
          <div>
            <p>Generated by B.J. Dhanlakshmi Mahaevents Admin Portal</p>
            <p className="font-mono">Reference Batch: {batchId}</p>
          </div>
          <div className="text-center w-48 border-t border-slate-400 pt-1">
            <p className="font-bold text-slate-800">Authorized Signatory</p>
            <p className="text-[9px]">B.J. Dhanlakshmi Mahaevents</p>
          </div>
        </div>
      </div>
    </>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// INDIVIDUAL PROPER WINNER CARD COMPONENT (EVERY WINNER GETS THIS COMPLETE CARD)
// ══════════════════════════════════════════════════════════════════════════
export function WinnerCard({
  winner,
  fallbackRank,
  scopeName,
  drawLevel,
}: {
  winner: WinnerItem;
  fallbackRank: number;
  scopeName: string;
  drawLevel?: string;
}) {
  const sequenceNo = winner.reveal_order || fallbackRank;
  const isGrandPrize = winner.prize_tier === 1;
  const hasLoan = Boolean(winner.loan_number && String(winner.loan_number).trim());
  const loanDisplay = hasLoan ? String(winner.loan_number).trim() : 'Not Available';

  return (
    <div
      className={`rounded-2xl bg-white border transition-all duration-300 flex flex-col justify-between overflow-hidden relative shadow-xs hover:shadow-xl group min-h-[380px] ${isGrandPrize
          ? 'border-[#C79A3B] ring-1 ring-[#C79A3B]/40 hover:border-[#C79A3B]'
          : 'border-slate-200/90 hover:border-[#1557B0]'
        }`}
    >
      {/* Top Metallic Border Accent */}
      <div
        className={`h-1.5 w-full ${isGrandPrize
            ? 'bg-gradient-to-r from-[#C79A3B] via-[#F5D77F] to-[#C79A3B]'
            : 'bg-gradient-to-r from-[#0B1F3A] via-[#1557B0] to-[#0B1F3A]'
          }`}
      />

      <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between gap-3">
        {/* 1. Card Top Bar: Rank Badge + Level Pill + Coupon Badge */}
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          {/* Winner Rank Badge */}
          <div
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl font-mono text-xs font-black shadow-2xs shrink-0 ${isGrandPrize
                ? 'bg-gradient-to-r from-[#0B1F3A] to-[#1557B0] text-[#F5D77F] border border-[#C79A3B]/60'
                : 'bg-[#0B1F3A] text-white'
              }`}
          >
            {isGrandPrize ? (
              <Crown className="w-3.5 h-3.5 text-[#F5D77F]" />
            ) : (
              <Trophy className="w-3.5 h-3.5 text-[#C79A3B]" />
            )}
            <span>#{sequenceNo}</span>
          </div>

          {/* Level / Category Pill */}
          <span className="text-[10px] font-bold tracking-wider uppercase px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
            {winner.draw_level ? levelLabel(winner.draw_level) : drawLevel ? levelLabel(drawLevel) : 'Draw'}
          </span>

          {/* Coupon ID Pill */}
          <div className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-[#1557B0]/10 border border-[#1557B0]/25 text-[#1557B0] font-mono text-xs font-bold min-w-0 max-w-full">
            <Ticket className="w-3 h-3 shrink-0" />
            <span className="truncate">{winner.coupon_id}</span>
          </div>
        </div>

        {/* 2. Winner Identity Header */}
        <div className="space-y-1 min-w-0 pt-1">
          <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
            Winner
          </div>
          <h4
            className="text-base sm:text-lg font-black text-[#0B1F3A] tracking-tight leading-snug break-words group-hover:text-[#1557B0] transition-colors"
            title={winner.customer_name}
          >
            {winner.customer_name}
          </h4>
          {winner.customer_mobile && (
            <p className="text-[11px] font-mono text-slate-400 font-medium">
              {winner.customer_mobile}
            </p>
          )}
        </div>

        {/* 3. Dedicated Visual Prize Card Section */}
        <div className="rounded-xl bg-gradient-to-br from-amber-50/60 via-slate-50 to-amber-50/30 border border-amber-200/70 p-3 flex flex-col items-center text-center relative overflow-hidden my-1">
          {/* Subtle background glow */}
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,_rgba(199,154,59,0.1)_0%,_transparent_70%)] pointer-events-none" />

          {/* Prize Image Container */}
          <div className="w-full h-24 sm:h-28 flex items-center justify-center p-1 relative z-10">
            {winner.prize_image ? (
              <img
                src={winner.prize_image}
                alt={winner.prize_name}
                className="max-h-full max-w-full object-contain filter drop-shadow-md group-hover:scale-105 transition-transform duration-300"
              />
            ) : (
              <div className="w-16 h-16 rounded-2xl bg-[#0B1F3A]/5 border border-[#C79A3B]/40 flex items-center justify-center text-[#C79A3B]">
                <Gift className="w-8 h-8" />
              </div>
            )}
          </div>

          {/* Prize Title & Tier Label */}
          <div className="mt-1 relative z-10 w-full">
            <span className="text-[10px] font-bold text-[#C79A3B] uppercase tracking-widest block">
              {isGrandPrize ? 'Grand Prize' : winner.prize_tier ? `Tier ${winner.prize_tier} Prize` : 'Prize Won'}
            </span>
            <div
              className="text-sm font-black text-[#0B1F3A] truncate mt-0.5 leading-tight"
              title={winner.prize_name}
            >
              {winner.prize_name}
            </div>
          </div>
        </div>

        {/* 4. Structured Loan Number & Location Details */}
        <div className="space-y-2 text-xs pt-2 border-t border-slate-100 min-w-0">
          {/* Loan Number Row */}
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span className="text-slate-500 font-semibold text-[11px]">Loan No:</span>
            <span
              title={hasLoan ? loanDisplay : undefined}
              className={`font-mono text-xs font-bold px-2 py-0.5 rounded border truncate text-right ${hasLoan
                  ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
                  : 'text-slate-500 bg-slate-100 border-slate-200'
                }`}
            >
              {loanDisplay}
            </span>
          </div>

          {/* Dealer / Shop Row */}
          {winner.shop_name && (
            <div className="flex items-center justify-between gap-2 min-w-0">
              <span className="text-slate-500 font-semibold text-[11px] flex items-center gap-1 shrink-0">
                <Store className="w-3 h-3 text-slate-400" />
                <span>Shop:</span>
              </span>
              <span
                className="font-medium text-slate-700 truncate text-right max-w-[150px]"
                title={winner.shop_name}
              >
                {winner.shop_name}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Card Footer: Verified Badge */}
      <div className="px-4 py-2 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between text-[11px]">
        <span className="text-slate-400 font-mono text-[10px]">
          ID #{winner.id || sequenceNo}
        </span>
        <span className="text-emerald-700 font-bold flex items-center gap-1 text-[11px]">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          <span>Verified Winner</span>
        </span>
      </div>
    </div>
  );
}
