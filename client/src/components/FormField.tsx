import type { ComponentProps } from 'react'
import type { FieldError } from 'react-hook-form'

type Props = ComponentProps<'input'> & {
  label: string
  error?: FieldError
}

export default function FormField({ label, error, id, ...inputProps }: Props) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">
        {label}
      </label>
      <input
        id={id}
        {...inputProps}
        className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900 focus:border-slate-500 focus:outline-none"
      />
      {error && <p className="mt-1 text-sm text-red-600">{error.message}</p>}
    </div>
  )
}