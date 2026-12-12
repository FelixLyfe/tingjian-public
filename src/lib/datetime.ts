export const dateInput = (time:number) => new Date(time-new Date(time).getTimezoneOffset()*60000).toISOString().slice(0,16);
export const editedTime = (value:FormDataEntryValue|null,original:number) => value===dateInput(original)?original:new Date(String(value)).getTime();
