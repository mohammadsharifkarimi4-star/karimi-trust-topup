export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    supabaseUrl: process.env.LEDGER_SUPABASE_URL || '',
    supabaseKey: process.env.LEDGER_SUPABASE_ANON_KEY || ''
  });
}
