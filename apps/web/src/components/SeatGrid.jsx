import { useMemo } from 'react';
import { formatNumber } from '../utils/format.js';

export function SeatGrid({ seats = [], selectedSeatIds = [], onToggleSeat, disabled = false }) {
  const groupedRows = useMemo(() => {
    const map = new Map();
    for (const seat of seats) {
      const label = seat.rowLabel;
      if (!map.has(label)) map.set(label, []);
      map.get(label).push(seat);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([rowLabel, rowSeats]) => ({
        rowLabel,
        seats: rowSeats.sort((x, y) => x.seatNumber - y.seatNumber),
      }));
  }, [seats]);

  const selectedSet = useMemo(() => new Set(selectedSeatIds), [selectedSeatIds]);

  return (
    <div>
      <div className="seat-legend">
        <span className="seat-legend-item">
          <span className="seat-swatch" />
          <span>آزاد</span>
        </span>
        <span className="seat-legend-item">
          <span className="seat-swatch selected" />
          <span>انتخاب شما</span>
        </span>
        <span className="seat-legend-item">
          <span className="seat-swatch reserved" />
          <span>رزروشده</span>
        </span>
        <span className="seat-legend-item">
          <span className="seat-swatch sold" />
          <span>فروخته‌شده</span>
        </span>
      </div>

      <div className="seat-stage">صحنه / جایگاه اجرا</div>

      <div className="seat-rows">
        {groupedRows.map((row) => (
          <div key={row.rowLabel} className="seat-row">
            <span className="seat-row-label ltr">ردیف {row.rowLabel}</span>
            {row.seats.map((seat) => {
              const isSelected = selectedSet.has(seat.seatId);
              const isAvailable = seat.status === 'AVAILABLE';
              const cls = isSelected
                ? 'selected'
                : seat.status === 'RESERVED'
                  ? 'reserved'
                  : seat.status === 'SOLD'
                    ? 'sold'
                    : 'available';

              return (
                <button
                  key={seat.seatId}
                  type="button"
                  className={`seat-btn ${cls}`}
                  disabled={disabled || !isAvailable}
                  aria-pressed={isSelected}
                  aria-label={`ردیف ${seat.rowLabel} صندلی ${seat.seatNumber} — ${
                    isSelected
                      ? 'انتخاب‌شده'
                      : seat.status === 'AVAILABLE'
                        ? 'آزاد'
                        : seat.status === 'RESERVED'
                          ? 'رزروشده'
                          : 'فروخته‌شده'
                  }`}
                  onClick={() => onToggleSeat?.(seat)}
                >
                  {formatNumber(seat.seatNumber)}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
