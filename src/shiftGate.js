// Where a "start / next shift" request stands. The line (Python) has to confirm, so the request keeps
// loading until it does: a slow line or a 30 s "unconfirmed" stays loading (Python can still answer late),
// and only a real refusal fails. `request.fromShiftId` is the shift that was active when it was sent.
export function shiftSyncMode({ request, shift, pendingShift, command, timedOut }) {
  if (!request) return null;
  if (shift?.status === 'active' && shift.id !== request.fromShiftId || command?.status === 'confirmed') return 'success';
  if (command?.status === 'scheduled' || pendingShift && !request.hadPending) return 'scheduled';
  if (['failed', 'rejected'].includes(command?.status)) return 'failed';
  if (timedOut || command?.status === 'unconfirmed') return 'slow';
  return 'waiting';
}

// Which state the "no active shift" popup is in.
export function shiftGateMode({ request, active, pendingShift, command, timedOut }) {
  if (!request || pendingShift) return 'idle'; // nothing requested, or the shift is scheduled for later
  if (active) return 'success';
  const mode = shiftSyncMode({ request, command, timedOut });
  return mode === 'scheduled' ? 'idle' : mode;
}
