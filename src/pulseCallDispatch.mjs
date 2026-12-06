// A pulse may only open the application's simulated ringer. Busy, quiet,
// unavailable, or blocked targets can get a silent opt-in chat nudge instead.
export function dispatchPulseCall({quiet,interrupting,canFallback,ring,nudge}) {
  if(!quiet&&!interrupting&&ring()===true)return true
  if(canFallback&&nudge()===true)return 'quiet-message'
  return false
}
