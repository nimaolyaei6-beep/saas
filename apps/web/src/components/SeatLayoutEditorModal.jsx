import { useEffect, useState } from 'react';
import { Modal } from './Modal.jsx';
import { Banner, Field } from './ui.jsx';
import { formatNumber } from '../utils/format.js';

function seatsToText(seats = []) {
  return seats
    .slice()
    .sort((a, b) => a.rowLabel.localeCompare(b.rowLabel, 'en') || a.seatNumber - b.seatNumber)
    .map((s) => `${s.rowLabel},${s.seatNumber}`)
    .join('\n');
}

function parseSeatsText(raw) {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const seen = new Set();
  const result = [];

  for (let i = 0; i < lines.length; i += 1) {
    const parts = lines[i].split(/[,\s]+/).filter(Boolean);
    if (parts.length !== 2) {
      return { error: `خط ${i + 1}: قالب صحیح «ردیف,شماره» است (مثال: A,1).` };
    }
    const rowLabel = parts[0].trim().toUpperCase();
    const seatNumber = Number(parts[1]);
    if (!rowLabel || rowLabel.length > 20) {
      return { error: `خط ${i + 1}: برچسب ردیف باید بین ۱ تا ۲۰ کاراکتر باشد.` };
    }
    if (!Number.isInteger(seatNumber) || seatNumber < 1) {
      return { error: `خط ${i + 1}: شماره صندلی باید عدد صحیح مثبت باشد.` };
    }
    const key = `${rowLabel}::${seatNumber}`;
    if (seen.has(key)) {
      return { error: `صندلی تکراری در خط ${i + 1}: ${rowLabel}-${seatNumber}` };
    }
    seen.add(key);
    result.push({ rowLabel, seatNumber });
  }

  return { seats: result };
}

export function SeatLayoutEditorModal({ open, venue, onClose, onSave }) {
  const [text, setText] = useState('');
  const [rowLabelsInput, setRowLabelsInput] = useState('A,B,C');
  const [seatsPerRow, setSeatsPerRow] = useState('10');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && venue) {
      setText(seatsToText(venue.seats || []));
      setError('');
    }
  }, [open, venue]);

  const handleGenerate = () => {
    setError('');
    const labels = rowLabelsInput
      .split(/[,،\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const count = Number(seatsPerRow);
    if (labels.length === 0 || !Number.isInteger(count) || count < 1 || count > 200) {
      setError('لطفاً برچسب ردیف‌ها (مثال: A,B,C) و تعداد صندلی معتبر (۱ تا ۲۰۰) وارد کنید.');
      return;
    }
    const lines = [];
    for (const label of labels) {
      for (let n = 1; n <= count; n += 1) {
        lines.push(`${label},${n}`);
      }
    }
    setText(lines.join('\n'));
  };

  const handleSubmit = async () => {
    setError('');
    const parsed = parseSeatsText(text);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    setSaving(true);
    try {
      await onSave(parsed.seats);
      onClose();
    } catch (err) {
      setError(err?.message || 'ذخیره چیدمان صندلی‌ها ناموفق بود.');
    } finally {
      setSaving(false);
    }
  };

  const lineCount = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean).length;

  return (
    <Modal
      open={open}
      size="lg"
      title={`چیدمان صندلی‌های سالن: ${venue?.name || ''}`}
      onClose={saving ? undefined : onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>
            انصراف
          </button>
          <button type="button" className="btn btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? 'در حال ذخیره...' : 'ذخیره چیدمان جدید'}
          </button>
        </>
      }
    >
      <div className="stack-md">
        {error && <Banner tone="danger">{error}</Banner>}

        <div className="panel" style={{ backgroundColor: 'var(--color-surface-hover)' }}>
          <div className="panel-body stack-sm">
            <div className="text-sm fw-600">ساخت سریع شبکه‌ای</div>
            <div className="form-row-2">
              <Field label="نام ردیف‌ها (جدا شده با ویرگول)" htmlFor="gen-rows">
                <input
                  id="gen-rows"
                  type="text"
                  dir="ltr"
                  className="input input-sm"
                  value={rowLabelsInput}
                  onChange={(e) => setRowLabelsInput(e.target.value)}
                  placeholder="A,B,C,D"
                />
              </Field>
              <Field label="تعداد صندلی در هر ردیف" htmlFor="gen-cols">
                <input
                  id="gen-cols"
                  type="number"
                  min={1}
                  max={200}
                  dir="ltr"
                  className="input input-sm"
                  value={seatsPerRow}
                  onChange={(e) => setSeatsPerRow(e.target.value)}
                />
              </Field>
            </div>
            <div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleGenerate}>
                تولید لیست صندلی‌ها
              </button>
            </div>
          </div>
        </div>

        <Field
          label={`فهرست صندلی‌ها (${formatNumber(lineCount)} صندلی)`}
          htmlFor="seat-lines"
          hint="در هر خط یک صندلی با قالب «ردیف,شماره» بنویسید (مثال: A,1). با ذخیره، چیدمان قبلی به‌صورت کامل جایگزین می‌شود."
        >
          <textarea
            id="seat-lines"
            dir="ltr"
            className="textarea mono"
            style={{ minHeight: 220 }}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'A,1\nA,2\nB,1'}
          />
        </Field>

        <Banner tone="warning">
          در صورتی که سانس زمان‌بندی‌شده‌ای (SCHEDULED) برای این سالن وجود داشته باشد، بک‌اند تغییر چیدمان را مسدود می‌کند.
        </Banner>
      </div>
    </Modal>
  );
}
