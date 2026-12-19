import {Anvil, Box, Flame, Layers, ScrollText} from 'lucide-react';
import type {ServerStatus, ServerType} from '../types';

interface ServerTypeIconProps {
  type: ServerType;
  status?: ServerStatus;
  size?: 'sm' | 'md' | 'lg';
  showDot?: boolean;
}

const STYLE_MAP: Record<ServerType, {bg: string; fg: string; ring: string}> = {
  PAPER: {bg: 'bg-[#2a3b2c]', fg: 'text-[#86efac]', ring: 'border-[#3a543d]'},
  VANILLA: {bg: 'bg-[#3b3322]', fg: 'text-[#fde047]', ring: 'border-[#574a2f]'},
  FABRIC: {bg: 'bg-[#3a342c]', fg: 'text-[#e5d4b8]', ring: 'border-[#544a3d]'},
  FORGE: {bg: 'bg-[#2b2e44]', fg: 'text-[#a5b4fc]', ring: 'border-[#3e4363]'},
  NEOFORGE: {bg: 'bg-[#3d2922]', fg: 'text-[#fdba74]', ring: 'border-[#5e3c30]'},
};

export function ServerTypeIcon({type, status, size = 'md', showDot = false}: ServerTypeIconProps) {
  const styles = STYLE_MAP[type];
  const dims = size === 'sm' ? 'h-7 w-7' : size === 'lg' ? 'h-11 w-11' : 'h-9 w-9';
  const iconSize = size === 'sm' ? 14 : size === 'lg' ? 20 : 17;
  const dotColor =
    status === 'online'
      ? 'bg-[#22c55e]'
      : status === 'starting' || status === 'stopping'
        ? 'bg-[#eab308]'
        : status === 'error'
          ? 'bg-[#ef4444]'
          : null;

  const Icon =
    type === 'PAPER'
      ? ScrollText
      : type === 'VANILLA'
        ? Box
        : type === 'FABRIC'
          ? Layers
          : type === 'NEOFORGE'
            ? Flame
            : Anvil;

  return (
    <span className={`relative inline-flex shrink-0 items-center justify-center rounded-full border ${dims} ${styles.bg} ${styles.fg} ${styles.ring}`}>
      <Icon size={iconSize} strokeWidth={1.85} />
      {showDot && dotColor && (
        <span
          aria-label={`Status: ${status}`}
          className={`absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#1e2129] ${dotColor}`}
        />
      )}
    </span>
  );
}

export function formatServerTypeLabel(type: ServerType): string {
  switch (type) {
    case 'PAPER':
      return 'Paper';
    case 'VANILLA':
      return 'Vanilla';
    case 'FABRIC':
      return 'Fabric';
    case 'FORGE':
      return 'Forge';
    case 'NEOFORGE':
      return 'NeoForge';
  }
}
