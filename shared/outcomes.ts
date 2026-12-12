import { z } from 'zod';
export const feedbackOutcome=z.object({
 feedbackId:z.string().uuid(),revision:z.number(),complete:z.boolean(),themeCount:z.number(),improvementCount:z.number(),
 demands:z.array(z.object({id:z.string().uuid(),text:z.string(),status:z.string(),complete:z.boolean(),reason:z.string(),themeId:z.string().uuid().nullable(),themeTitle:z.string(),themeStatus:z.string(),observationRound:z.number().nullable(),
 improvements:z.array(z.object({id:z.string().uuid(),title:z.string(),status:z.string(),effective:z.boolean(),reviewRound:z.number().nullable()}))}))
});
