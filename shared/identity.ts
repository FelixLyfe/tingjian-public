import { z } from 'zod';
export const roleSchema = z.enum(['product', 'technical', 'super_admin']);
export type Role = z.infer<typeof roleSchema>;
export const roleLabels: Record<Role, string> = { product: '产品负责人', technical: '技术负责人', super_admin: '超级管理员' };
export const roleCapabilities: Record<Role, string[]> = {
  product: ['govern', 'manage-theme', 'verify-improvement', 'verify-theme'],
  technical: ['execute'],
  super_admin: ['admin'],
};
export const principalSchema = z.object({ id:z.string(), name:z.string(), role:roleSchema, capabilities:z.array(z.string()), configured:z.boolean() });
