import { useEffect, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { geocodeSearch } from '../api';
import type { PlaceOption } from '../types';

interface Props {
  label: string;
  placeholder: string;
  value: string;
  onChangeText: (text: string) => void;
  onSelectPlace: (place: PlaceOption) => void;
}

export function LocationInput({
  label,
  placeholder,
  value,
  onChangeText,
  onSelectPlace,
}: Props) {
  const [options, setOptions] = useState<PlaceOption[]>([]);
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  function handleUserInput(nextValue: string) {
    onChangeText(nextValue);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    const q = nextValue.trim();
    if (q.length < 2) {
      setOptions([]);
      setOpen(false);
      return;
    }
    timerRef.current = window.setTimeout(async () => {
      try {
        const res = await geocodeSearch(q);
        setOptions(res);
        setOpen(res.length > 0);
      } catch {
        setOptions([]);
        setOpen(false);
      }
    }, 300);
  }

  return (
    <div className="field" ref={boxRef}>
      <label className="field-label">{label}</label>
      <div className="input-wrap">
        <MapPin size={15} className="input-icon" />
        <input
          type="text"
          value={value}
          placeholder={placeholder}
          onChange={(e) => handleUserInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
          autoComplete="off"
        />
      </div>
      {open && options.length > 0 && (
        <ul className="autocomplete-list">
          {options.map((opt, i) => (
            <li key={`${opt.lat}-${opt.lon}-${i}`}>
              <button
                type="button"
                onClick={() => {
                  onSelectPlace(opt);
                  setOpen(false);
                }}
              >
                <span className="opt-label">{opt.label}</span>
                <span className="opt-coords">
                  {opt.lat.toFixed(2)}, {opt.lon.toFixed(2)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
