import { Check } from "lucide-react";
import { CHOICES, REST, stemStyle } from "../lib/stems";

interface Props {
  value: string[];
  onChange: (stems: string[]) => void;
}

/** Pistas que se quieren por separado. */
export function StemPicker({ value, onChange }: Props) {
  const rest = CHOICES.filter((name) => !value.includes(name)).map((name) =>
    stemStyle(name).label.toLowerCase(),
  );

  return (
    <div>
      <div role="group" aria-label="Pistas" className="flex flex-wrap gap-2">
        {CHOICES.map((name) => {
          const { label, color } = stemStyle(name);
          const on = value.includes(name);
          return (
            <button
              key={name}
              type="button"
              aria-pressed={on}
              onClick={() =>
                onChange(on ? value.filter((n) => n !== name) : [...value, name])
              }
              className={`flex min-h-11 items-center gap-2.5 rounded-lg pr-4 pl-3 text-[0.9375rem] font-medium transition-colors ${
                on ? "bg-line" : "bg-raised text-dim hover:text-ink"
              }`}
            >
              <span
                aria-hidden
                className="grid size-5 place-items-center rounded-[5px] border-2 text-console"
                style={{
                  borderColor: `var(${color})`,
                  background: on ? `var(${color})` : "transparent",
                }}
              >
                {on && <Check size={14} strokeWidth={4} />}
              </span>
              {label}
            </button>
          );
        })}
      </div>
      <p className="mt-3 max-w-xl text-sm text-dim">
        {value.length === 0
          ? "Elige al menos una pista."
          : `Todo lo demás irá junto en ${stemStyle(REST).label}${
              rest.length ? `: ${rest.join(", ")} y otros instrumentos` : ""
            }.`}
        {value.includes("piano") && " Teclado es experimental y puede colarse otro instrumento."}
      </p>
    </div>
  );
}
