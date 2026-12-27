// Uses the MJ's existing session and room ownership; never an administrative key.
export async function fetchSessionRolls(client, session, until) {
  const { data: auth, error: authError } = await client.auth.getUser();
  if (authError || !auth?.user) throw new Error('Connectez-vous à Dice Forge sur ce serveur avec le compte MJ.');
  const { data: room, error: roomError } = await client.from('rooms').select('owner_id')
    .eq('room_code', session.room).maybeSingle();
  if (roomError) throw roomError;
  if (!room || room.owner_id !== auth.user.id) throw new Error('Seul le créateur de cette salle peut récupérer le journal MJ.');

  const latest = !session.roll_sync.error && session.rolls.at(-1)?.created_at;
  const since = latest || session.started_at;
  const rows = [];
  let offset = 0;
  while (true) {
    const { data, error, count } = await client.from('rolls')
      .select('id,room_code,created_at,player_name,expression,rolls_detail,total,is_crit,is_fail,is_hidden', { count: 'exact' })
      .eq('room_code', session.room).neq('expression', '— Partie créée —')
      .gte('created_at', since).lte('created_at', until)
      .order('created_at', { ascending: true }).order('id', { ascending: true })
      .range(offset, offset + 499);
    if (error) throw error;
    if (!Array.isArray(data) || !Number.isInteger(count)) throw new Error('Récupération incomplète : nombre total de jets indisponible.');
    if (!data.length && offset < count) throw new Error('Récupération interrompue avant le dernier jet. Réessayez.');
    rows.push(...data);
    offset += data.length;
    if (offset >= count) return rows;
  }
}
