// Adapted from shadcn/ui base-nova Button (MIT); use the existing Tingjian brand styles.
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';
const buttonVariants = cva('button', {
  variants: { variant: { default: 'primary', outline: '', ghost: 'quiet', destructive: 'danger' }, size: { default: '', sm: 'small' } },
  defaultVariants: { variant: 'default', size: 'default' },
});
export function Button({ className, variant, size, ...props }: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}
