export const permissionNames: Record<string, [string, string]> = {
  'files.select': ['选择文件', '通过系统文件选择器导入或导出用户选中的文件'],
  'clipboard.image': ['读取剪贴板图片', '允许导入剪贴板中的图片'],
  'links.open': ['打开网址', '允许在浏览器中打开外部链接'],
  'storage.own': ['保存自身数据', '访问插件自己的记录、设置和专属数据文件夹。同步文件需另行确认'],
  'notifications.send': ['发送通知', '向通知中心和系统发送提醒'],
  'resources.read': ['读取共享资源', '通过授权的资源接口读取其他插件内容'],
  'resources.write': ['修改共享资源', '通过授权的资源接口创建或更新其他插件内容'],
  'events.publish': ['发布事件', '向应用中的其他功能发送事件'],
  'events.subscribe': ['接收事件', '响应应用中的相关事件'],
  'scheduler.own': ['后台定时任务', '安排这个插件自己的定时操作'],
};
