import React from 'react';

export default function TimezoneField({profile,onChange}) {
  const mode=profile.id||profile.timezoneMode==='fixed'?'fixed':'proxy';
  const checkBeforeOpen=profile.fingerprint?.mode==='kernel'&&(!profile.id||!!profile.fingerprint?.native?.virtualHardware)||profile.template==='claude';
  return <div className="field timezone-field"><span>时区</span>
    {!profile.id&&<select aria-label="时区策略" value={mode} onChange={e=>onChange('timezoneMode',e.target.value)}>
      <option value="proxy">{checkBeforeOpen?'创建时识别，打开前核对代理时区':'创建时跟随代理识别一次并固定'}</option>
      <option value="fixed">手动指定固定时区</option>
    </select>}
    {mode==='fixed'&&<input aria-label="指定时区" value={profile.timezone||'Asia/Shanghai'} placeholder="Asia/Shanghai" onChange={e=>onChange('timezone',e.target.value)}/>}
    <small>{mode==='proxy'?(checkBeforeOpen?'创建时经所选代理识别并保存。':'仅创建时经所选代理识别；失败不会创建，后续启动不自动改变。'):profile.id?'此环境时区已固定；修改需核对原值与新值并再次确认。':'填写 IANA 时区，例如 Asia/Tokyo。'} {checkBeforeOpen&&'每次打开前核对代理出口；查不到或与保存值不同，会先请你确认，未确认不会打开或自动改值。'} {profile.fingerprint?.mode==='kernel'?'手动浏览和 AI 后台均使用此固定时区，切换操作方式不会改变。':'保存的时区用于 AI 后台；手动 Chrome 网页仍使用本机时区。'}</small>
  </div>;
}
