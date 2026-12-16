import {createContext} from 'react'

// Only explicit user-interface surfaces may provide an owner.
export const SugarJarScopeContext=createContext<string|null>(null)
