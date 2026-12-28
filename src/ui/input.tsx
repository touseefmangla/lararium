'use client'

import * as React from 'react'
import { useLocale } from 'next-intl'

import { cn } from '@/utils'
import { Calendar } from 'lucide-react'

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>
export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>

export const InputGlobalStyles = cn(
  'flex h-9 w-full rounded-lg border-2 border-ocean-200/50 bg-ocean-200/15',
  'px-3 py-1 text-sm text-ocean-200 font-medium shadow-center-sm transition-colors file:border-0',
  'file:bg-transparent file:text-sm file:font-medium placeholder:text-ocean-200',
  'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ocean-200/50',
  'disabled:cursor-not-allowed disabled:opacity-50 transition-shadow duration-200'
)

const LTR_INPUT_TYPES = ['date', 'number', 'email', 'password', 'url', 'tel']

/**
 * Text direction props for free-text fields. In the Urdu locale, text fields default to
 * right-to-left Urdu input with the Nastaliq font, while date/number/email/password/url
 * fields stay left-to-right. A caller-provided `dir` always wins.
 * @param dir {string | undefined} - Caller-provided direction
 * @param type {string | undefined} - Input type; omit for textareas
 */
export function useTextDirection(
  dir?: string,
  type?: string
): { rtl: boolean; dir?: string; lang?: string; className?: string } {
  const isUrdu = useLocale() === 'ur'
  const isTextLike = type === undefined || type === 'text' || type === 'search'

  if (dir !== undefined) return { rtl: dir === 'rtl', dir }
  if (isUrdu && isTextLike) {
    return { rtl: true, dir: 'rtl', lang: 'ur', className: 'font-urdu leading-[2.2]' }
  }
  if (isUrdu && LTR_INPUT_TYPES.includes(type!)) return { rtl: false, dir: 'ltr' }
  return { rtl: false }
}

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, dir, ...props }, ref) => {
    const isDate = type === 'date'
    const { rtl, className: directionClassName, ...direction } = useTextDirection(dir, type)

    return (
      <div className="relative w-fit">
        <input
          type={type}
          ref={ref}
          {...direction}
          className={cn(InputGlobalStyles, rtl ? 'pl-8' : 'pr-8', directionClassName, className, {
            'cursor-pointer appearance-none': isDate,
            '[&::-webkit-calendar-picker-indicator]:opacity-0': isDate,
            '[&::-webkit-calendar-picker-indicator]:absolute': isDate,
            '[&::-webkit-calendar-picker-indicator]:right-0': isDate && !rtl,
            '[&::-webkit-calendar-picker-indicator]:left-0': isDate && rtl,
            '[&::-webkit-calendar-picker-indicator]:w-full': isDate,
            '[&::-webkit-calendar-picker-indicator]:h-full': isDate,
          })}
          {...props}
        />

        {isDate && (
          <Calendar
            className={cn(
              'text-ocean-200 pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2',
              rtl ? 'left-3' : 'right-3'
            )}
          />
        )}
      </div>
    )
  }
)
Input.displayName = 'Input'

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, dir, ...props }, ref) => {
    const { rtl: _rtl, className: directionClassName, ...direction } = useTextDirection(dir)

    return (
      <textarea
        {...direction}
        className={cn(
          InputGlobalStyles,
          'resize-none',
          'min-h-[100px]',
          directionClassName,
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Textarea.displayName = 'Textarea'

export { Input, Textarea }
