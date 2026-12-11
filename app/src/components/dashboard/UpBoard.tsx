// /app/src/components/dashboard/UpBoard.tsx
//
// Up-board component for a single store.
// Shows the designer rotation: who is UP, WITH_CUSTOMER, ON_BREAK, or AVAILABLE.
// Styled per the app brand guide: clean, serif type, muted palette.

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import axios from "axios";
import { toast } from "react-toastify";
import { getErrorMessage } from "@/lib/toastError";

type StaffInfo = {
  id: number;
  displayName: string;
  role: string;
};

type BoardEntry = {
  id: number;
  staffMemberId: number;
  storeLocationId: number;
  position: number;
  status: "UP" | "WITH_CUSTOMER" | "ON_BREAK" | "AVAILABLE";
  statusSince: string;
  customerNote: string | null;
  staffMember: StaffInfo;
};

type UpBoardProps = {
  /** The StoreLocation id: the board is keyed by it. */
  storeId: number;
  storeLabel: string;
};

const STATUS_CONFIG: Record<
  string,
  { bg: string; border: string; text: string; badge: string; label: string }
> = {
  UP: {
    bg: "bg-white",
    border: "border-brand-blue",
    text: "text-brand-blue",
    badge: "bg-brand-blue text-white",
    label: "Up Next",
  },
  WITH_CUSTOMER: {
    bg: "bg-brand-linen",
    border: "border-brand-gold",
    text: "text-brand-blue",
    badge: "bg-brand-gold/20 text-brand-gold",
    label: "With Client",
  },
  ON_BREAK: {
    bg: "bg-brand-stripe",
    border: "border-brand-gray/40",
    text: "text-brand-gray",
    badge: "bg-brand-gray/10 text-brand-gray",
    label: "On Break",
  },
  AVAILABLE: {
    bg: "bg-white",
    border: "border-brand-accent-gray",
    text: "text-brand-black",
    badge: "bg-brand-stripe text-brand-gray",
    label: "Available",
  },
};

export default function UpBoard({ storeId, storeLabel }: UpBoardProps) {
  const router = useRouter();
  const [entries, setEntries] = useState<BoardEntry[]>([]);
  const [allStaff, setAllStaff] = useState<StaffInfo[]>([]);
  // False when the roster could not be loaded, so an empty panel is never
  // mistaken for "everyone is already signed in".
  const [rosterLoaded, setRosterLoaded] = useState(true);
  const [showClockIn, setShowClockIn] = useState(false);
  const [loading, setLoading] = useState(true);

  // A promise chain, so the polling effect sets no state synchronously.
  const fetchBoard = useCallback(
    () =>
      fetch(`/api/upboard/${storeId}`)
        .then(async (res) => {
          if (res.ok) setEntries(await res.json());
        })
        // The board re-polls every 15s, so a failed poll heals itself.
        .catch(() => undefined)
        .finally(() => setLoading(false)),
    [storeId],
  );

  useEffect(() => {
    fetchBoard();
    const interval = setInterval(fetchBoard, 15000);
    return () => clearInterval(interval);
  }, [fetchBoard]);

  const fetchStaff = async () => {
    // The board's own roster (staff.self, the key signing in needs), not
    // /api/staff, which is "Manage staff" and refused most roles.
    const res = await fetch("/api/upboard/roster");
    setRosterLoaded(res.ok);
    setAllStaff(res.ok ? await res.json() : []);
  };

  const clockIn = async (staffMemberId: number) => {
    try {
      const res = await axios.post<{ board: BoardEntry[] }>("/api/upboard/clock-in", {
        staffMemberId,
        storeLocationId: storeId,
      });
      setEntries(res.data.board);
      setShowClockIn(false);
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't sign them in."));
      fetchBoard();
    }
  };

  const doAction = async (staffMemberId: number, action: string) => {
    try {
      const res = await axios.post<{ board: BoardEntry[]; interactionId: number | null }>(
        "/api/upboard/action",
        { staffMemberId, action },
      );
      setEntries(res.data.board);
      if (res.data.interactionId) {
        router.push(`/app/interactions/${res.data.interactionId}`);
      }
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't move them on the board."));
      fetchBoard();
    }
  };

  const clockOut = async (staffMemberId: number) => {
    try {
      await axios.post("/api/upboard/clock-out", { staffMemberId });
    } catch (err) {
      toast.error(getErrorMessage(err, "Couldn't sign them out."));
    }
    fetchBoard();
  };

  const onBoardIds = new Set(entries.map((e) => e.staffMemberId));
  const availableToClockIn = allStaff.filter((s) => !onBoardIds.has(s.id));
  // Said instead of the list when there is nobody to offer. A roster that
  // failed to load must not read as "everyone is already signed in".
  let clockInNotice: string | null = null;
  if (!rosterLoaded) clockInNotice = "Could not load the staff list. Try again in a moment.";
  else if (availableToClockIn.length === 0) clockInNotice = "All designers are signed in";

  const upPerson = entries.find((e) => e.status === "UP");
  const withCustomer = entries.filter((e) => e.status === "WITH_CUSTOMER");
  const available = entries.filter((e) => e.status === "AVAILABLE");
  const onBreak = entries.filter((e) => e.status === "ON_BREAK");

  if (loading) {
    return (
      <div className="bg-white border border-brand-accent-gray/60 rounded-lg p-6">
        <h3 className="font-serif-display text-brand-blue text-lg tracking-wide mb-3">
          {storeLabel}
        </h3>
        <div className="text-brand-gray text-sm italic">Loading&hellip;</div>
      </div>
    );
  }

  return (
    <div className="bg-white border border-brand-accent-gray/60 rounded-lg p-5">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 mb-4 pb-3 border-b border-brand-stripe">
        <h3 className="font-serif-display text-brand-blue text-lg tracking-wide">{storeLabel}</h3>
        <button
          onClick={() => {
            fetchStaff();
            setShowClockIn(!showClockIn);
          }}
          className="min-h-11 shrink-0 text-sm font-serif-condensed font-semibold tracking-wide px-4 rounded-lg border border-brand-blue text-brand-blue hover:bg-brand-blue hover:text-white transition shadow-sm"
        >
          Sign In
        </button>
      </div>

      {/* Clock-in panel */}
      {showClockIn && (
        <div className="mb-4 border border-brand-stripe bg-brand-linen p-3 max-h-64 overflow-y-auto rounded-md">
          {clockInNotice ? (
            <div className="text-xs text-brand-gray italic py-2 text-center">{clockInNotice}</div>
          ) : (
            <div className="space-y-0.5">
              {availableToClockIn.map((s) => (
                <button
                  key={s.id}
                  onClick={() => clockIn(s.id)}
                  className="block w-full min-h-11 text-left px-3 py-2.5 text-sm font-serif text-brand-blue hover:bg-white transition-colors rounded-md"
                >
                  {s.displayName}
                  <span className="text-xs text-brand-gray ml-2 font-sans uppercase tracking-wider">
                    {s.role}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Board entries */}
      {entries.length === 0 ? (
        <div className="text-brand-gray text-sm italic py-8 text-center">No one signed in</div>
      ) : (
        <div className="space-y-2">
          {upPerson && <EntryRow entry={upPerson} onAction={doAction} onClockOut={clockOut} isUp />}
          {withCustomer.map((e) => (
            <EntryRow key={e.id} entry={e} onAction={doAction} onClockOut={clockOut} />
          ))}
          {available.map((e) => (
            <EntryRow key={e.id} entry={e} onAction={doAction} onClockOut={clockOut} />
          ))}
          {onBreak.map((e) => (
            <EntryRow key={e.id} entry={e} onAction={doAction} onClockOut={clockOut} />
          ))}
        </div>
      )}
    </div>
  );
}

function EntryRow({
  entry,
  onAction,
  onClockOut,
  isUp,
}: {
  entry: BoardEntry;
  onAction: (id: number, action: string) => void;
  onClockOut: (id: number) => void;
  isUp?: boolean;
}) {
  const cfg = STATUS_CONFIG[entry.status] || STATUS_CONFIG.AVAILABLE;

  return (
    <div
      className={`px-4 py-3 rounded-md border ${cfg.border} ${cfg.bg} ${
        isUp ? "border-l-4 shadow-sm" : "border-l-2"
      } transition-all`}
    >
      {/* Top row: name + badge */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-2">
        <span className={`font-serif text-sm ${cfg.text}`}>{entry.staffMember.displayName}</span>
        <span
          className={`text-[10px] font-sans uppercase tracking-widest px-2 py-0.5 rounded-sm ${cfg.badge}`}
        >
          {cfg.label}
        </span>
        {entry.customerNote && (
          <span className="text-xs text-brand-gray italic ml-1">&mdash; {entry.customerNote}</span>
        )}
      </div>

      {/* Bottom row: action buttons */}
      <div className="flex flex-wrap gap-2">
        {entry.status === "UP" && (
          <ActionBtn
            label="Take Client"
            onClick={() => onAction(entry.staffMemberId, "take_customer")}
          />
        )}
        {entry.status === "WITH_CUSTOMER" && (
          <ActionBtn
            label="Done"
            onClick={() => onAction(entry.staffMemberId, "finish_customer")}
          />
        )}
        {entry.status === "ON_BREAK" && (
          <ActionBtn
            label="Return"
            onClick={() => onAction(entry.staffMemberId, "return_from_break")}
          />
        )}
        {(entry.status === "UP" || entry.status === "AVAILABLE") && (
          <ActionBtn
            label="Break"
            onClick={() => onAction(entry.staffMemberId, "go_on_break")}
            variant="muted"
          />
        )}
        <ActionBtn
          label="Sign Out"
          onClick={() => onClockOut(entry.staffMemberId)}
          variant="muted"
        />
      </div>
    </div>
  );
}

// 44px tall: these are tapped on an iPad on the showroom floor, often while
// talking to a customer, and Apple's minimum touch target is 44pt. They were
// 26px, with 11px labels.
function ActionBtn({
  label,
  onClick,
  variant = "primary",
}: {
  label: string;
  onClick: () => void;
  variant?: "primary" | "muted";
}) {
  const styles = {
    primary: "bg-brand-blue text-white hover:bg-brand-black shadow-md",
    muted: "bg-white text-brand-blue border border-brand-blue hover:bg-brand-gray/10",
  };

  return (
    <button
      onClick={onClick}
      className={`min-h-11 text-sm font-serif-condensed font-semibold tracking-wide px-4 rounded-lg transition shadow-sm ${styles[variant]}`}
    >
      {label}
    </button>
  );
}
