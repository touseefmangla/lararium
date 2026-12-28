'use client'

import { JSX } from 'react'
import { Position, Handle } from 'reactflow'

/**
 * Invisible couple point on a card's bottom edge, where child lines start.
 */
export function VoidNode(): JSX.Element {
  return (
    <div className="h-0.5 w-0.5">
      <Handle
        type="target"
        id="top"
        position={Position.Top}
        className="bg-ocean-400! m-0! h-1! w-1! p-0! opacity-0"
        isConnectable={false}
      />
      <Handle
        type="source"
        id="bottom"
        position={Position.Bottom}
        className="bg-ocean-400! m-0! h-1! w-1! p-0! opacity-0"
        isConnectable={false}
      />
    </div>
  )
}
