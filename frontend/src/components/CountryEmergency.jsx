import React from 'react';
import { Ambulance, Shield, Flame, Phone, Hospital, Truck, Disc, Car } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { guardedTelDial } from '../utils/demoMode';

const EMERGENCY_CONFIG = [
  { key: 'ambulance', i18nKey: 'emergency.ambulance', short: 'AMB', Icon: Ambulance, color: '#DC2626' },
  { key: 'police',    i18nKey: 'emergency.police',    short: 'POL', Icon: Shield,    color: '#1D4ED8' },
  { key: 'fire',      i18nKey: 'emergency.fire',      short: 'FIR', Icon: Flame,     color: '#F59E0B' },
  { key: 'general',   i18nKey: 'emergency.disaster',  short: 'DIS', Icon: Phone,     color: '#22C55E' },
];



export default function CountryEmergency({ numbers, contacts }) {
  const { t } = useTranslation();
  if (!numbers) return null;

  const { police, ambulance, fire, general, highway } = numbers;
  const vals = { police, ambulance, fire, general };


  return (
    <>
      <div className="national-grid" role="group" aria-label={t("header.emergency_numbers")}>
        {EMERGENCY_CONFIG.map(({ key, i18nKey, short, Icon, color }) => {
          const num = vals[key];
          if (!num) return null;
          const label = key === 'general' && String(num) === '112' && t(i18nKey) === 'Disaster'
            ? 'Emergency' : t(i18nKey);

          return (
            <a
              key={key}
              href={`tel:${num}`}
              className="nat-card"
              id={`ce-btn-${key}`}
              data-num={num}
              aria-label={`Call ${label}: ${num}`}
              onClick={(e) => guardedTelDial(e, num, label)}
            >
              <div className="nat-icon" style={{ background: color + '22' }}>
                <Icon size={20} color={color} strokeWidth={2.3} />
              </div>
              <div className="nat-body">
                <div className="nat-label" data-short={short}>{label}</div>
                <div className="nat-num">{num}</div>
              </div>
            </a>
          );
        })}
      </div>
    </>
  );
}
