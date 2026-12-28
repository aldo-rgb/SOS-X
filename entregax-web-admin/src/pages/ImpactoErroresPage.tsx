// Impacto de Errores por familia (tarea 1248): pantalla para Gerencia,
// Dirección y Contabilidad. Lee el resumen que calcula el backend
// (erroresSistema.ts) a partir del campo de impacto obligatorio de las tareas
// de Error de Sistema. Vista por mes o acumulado por trimestre, con totales y
// exportación a CSV. Contabilidad solo consulta: aquí no se edita ni mueve
// dinero (la decisión de recuperación se registra desde la tarea).
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box, Paper, Typography, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, Button, ToggleButton, ToggleButtonGroup, CircularProgress, Stack,
  Snackbar, Alert, TextField, MenuItem,
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import DownloadIcon from '@mui/icons-material/Download';
import api from '../services/api';
import { fmtMXN } from '../utils/packageCosts';

interface FamiliaRow {
  familia: string;
  tareas: number;
  guias: number;
  monto_total: number | string;
  no_cobrado: number | string;
  cobrado_de_mas: number | string;
  en_riesgo: number | string;
  recuperado: number | string;
  condonado: number | string;
  pendiente_decision: number | string;
  reaperturas: number;
}

interface Resumen {
  modo: string;
  periodo: string;
  total: number;
  totales: Record<string, number>;
  familias: FamiliaRow[];
}

const n = (v: any) => Number(v || 0);

function ultimosMeses(cuantos: number): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const d = new Date();
  for (let i = 0; i < cuantos; i++) {
    const y = d.getFullYear(); const m = d.getMonth();
    const value = `${y}-${String(m + 1).padStart(2, '0')}`;
    const label = d.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });
    out.push({ value, label });
    d.setMonth(d.getMonth() - 1);
  }
  return out;
}

function ultimosTrimestres(cuantos: number): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const now = new Date();
  let y = now.getFullYear();
  let q = Math.floor(now.getMonth() / 3) + 1;
  for (let i = 0; i < cuantos; i++) {
    out.push({ value: `${y}-${q}`, label: `${y} · T${q}` });
    q -= 1; if (q < 1) { q = 4; y -= 1; }
  }
  return out;
}

export default function ImpactoErroresPage() {
  const [modo, setModo] = useState<'mes' | 'trimestre'>('mes');
  const meses = useMemo(() => ultimosMeses(12), []);
  const trimestres = useMemo(() => ultimosTrimestres(8), []);
  const [mes, setMes] = useState(meses[0]?.value || '');
  const [trimestre, setTrimestre] = useState(trimestres[0]?.value || '');
  const [data, setData] = useState<Resumen | null>(null);
  const [loading, setLoading] = useState(false);
  const [snack, setSnack] = useState<{ msg: string; sev: 'error' | 'success' } | null>(null);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const params = modo === 'trimestre' ? { quarter: trimestre } : { month: mes };
      const r = await api.get('/tasks/error-sistema/resumen', { params });
      setData(r.data);
    } catch (e: any) {
      setSnack({ msg: e?.response?.data?.error || 'No se pudo cargar el resumen', sev: 'error' });
    } finally { setLoading(false); }
  }, [modo, mes, trimestre]);

  useEffect(() => { cargar(); }, [cargar]);

  const exportarCSV = () => {
    if (!data) return;
    const head = ['Familia', 'Tareas', 'Reaperturas', 'Guias/ordenes', 'No cobrado', 'Cobrado de mas', 'En riesgo', 'Recuperado', 'Condonado', 'Pendiente de decision', 'Impacto total'];
    const rows = data.familias.map(f => [
      f.familia, f.tareas, f.reaperturas, f.guias,
      n(f.no_cobrado), n(f.cobrado_de_mas), n(f.en_riesgo),
      n(f.recuperado), n(f.condonado), n(f.pendiente_decision), n(f.monto_total),
    ]);
    const esc = (v: any) => `"${String(v).replace(/"/g, '""')}"`;
    const csv = [head, ...rows].map(r => r.map(esc).join(',')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `impacto-errores-${data.periodo}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  };

  const tot = data?.totales || {};

  const tile = (label: string, val: number, color: string) => (
    <Paper variant="outlined" sx={{ px: 2, py: 1.2, borderRadius: 2, flex: '1 1 150px', minWidth: 150 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>{label}</Typography>
      <Typography sx={{ fontWeight: 800, fontSize: '1.15rem', color, fontVariantNumeric: 'tabular-nums' }}>{fmtMXN(val)}</Typography>
    </Paper>
  );

  return (
    <Box sx={{ p: { xs: 2, md: 3 } }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1.5} sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 800 }}>Impacto de Errores</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Cuánto cuesta cada familia de error del tablero Error de Sistema. Fuente: el impacto capturado en cada tarea.
          </Typography>
        </Box>
        <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
          <ToggleButtonGroup size="small" exclusive value={modo}
            onChange={(_, v) => v && setModo(v)}>
            <ToggleButton value="mes">Mensual</ToggleButton>
            <ToggleButton value="trimestre">Trimestral</ToggleButton>
          </ToggleButtonGroup>
          {modo === 'mes' ? (
            <TextField select size="small" value={mes} onChange={e => setMes(e.target.value)} sx={{ minWidth: 180 }}>
              {meses.map(m => <MenuItem key={m.value} value={m.value}>{m.label}</MenuItem>)}
            </TextField>
          ) : (
            <TextField select size="small" value={trimestre} onChange={e => setTrimestre(e.target.value)} sx={{ minWidth: 140 }}>
              {trimestres.map(q => <MenuItem key={q.value} value={q.value}>{q.label}</MenuItem>)}
            </TextField>
          )}
          <Button size="small" variant="outlined" startIcon={<RefreshIcon />} onClick={cargar} disabled={loading}>Actualizar</Button>
          <Button size="small" variant="contained" startIcon={<DownloadIcon />} onClick={exportarCSV} disabled={!data || !data.familias.length}>CSV</Button>
        </Stack>
      </Stack>

      <Stack direction="row" gap={1.2} flexWrap="wrap" sx={{ mb: 2 }}>
        {tile('No cobrado', n(tot.no_cobrado), '#B23F12')}
        {tile('Cobrado de más', n(tot.cobrado_de_mas), '#8A4B00')}
        {tile('En riesgo', n(tot.en_riesgo), '#1565C0')}
        {tile('Recuperado', n(tot.recuperado), '#1E7D34')}
        {tile('Pendiente de decisión', n(tot.pendiente_decision), '#C0392B')}
      </Stack>

      <Paper variant="outlined" sx={{ borderRadius: 2, overflow: 'hidden' }}>
        {loading ? (
          <Box sx={{ p: 4, textAlign: 'center' }}><CircularProgress size={28} /></Box>
        ) : (
          <TableContainer sx={{ maxHeight: '60vh' }}>
            <Table stickyHeader size="small">
              <TableHead>
                <TableRow sx={{ '& th': { fontWeight: 800, bgcolor: '#F6F3EE' } }}>
                  <TableCell>Familia</TableCell>
                  <TableCell align="right">Tareas</TableCell>
                  <TableCell align="right">Reaperturas</TableCell>
                  <TableCell align="right">Guías</TableCell>
                  <TableCell align="right">No cobrado</TableCell>
                  <TableCell align="right">Cobrado de más</TableCell>
                  <TableCell align="right">En riesgo</TableCell>
                  <TableCell align="right">Recuperado</TableCell>
                  <TableCell align="right">Condonado</TableCell>
                  <TableCell align="right">Pend. decisión</TableCell>
                  <TableCell align="right">Impacto total</TableCell>
                </TableRow>
              </TableHead>
              <TableBody sx={{ '& td': { fontVariantNumeric: 'tabular-nums' } }}>
                {(data?.familias || []).map((f, i) => (
                  <TableRow key={i} hover>
                    <TableCell sx={{ fontWeight: 600 }}>{f.familia}</TableCell>
                    <TableCell align="right">{f.tareas}</TableCell>
                    <TableCell align="right" sx={{ color: n(f.reaperturas) > 2 ? '#C0392B' : 'inherit', fontWeight: n(f.reaperturas) > 2 ? 800 : 400 }}>{f.reaperturas}</TableCell>
                    <TableCell align="right">{f.guias}</TableCell>
                    <TableCell align="right">{fmtMXN(n(f.no_cobrado))}</TableCell>
                    <TableCell align="right">{fmtMXN(n(f.cobrado_de_mas))}</TableCell>
                    <TableCell align="right">{fmtMXN(n(f.en_riesgo))}</TableCell>
                    <TableCell align="right" sx={{ color: '#1E7D34' }}>{fmtMXN(n(f.recuperado))}</TableCell>
                    <TableCell align="right">{fmtMXN(n(f.condonado))}</TableCell>
                    <TableCell align="right" sx={{ color: n(f.pendiente_decision) > 0 ? '#C0392B' : 'inherit', fontWeight: n(f.pendiente_decision) > 0 ? 700 : 400 }}>{fmtMXN(n(f.pendiente_decision))}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 800 }}>{fmtMXN(n(f.monto_total))}</TableCell>
                  </TableRow>
                ))}
                {!data?.familias?.length && (
                  <TableRow><TableCell colSpan={11} sx={{ textAlign: 'center', py: 4, color: 'text.secondary' }}>Sin tareas de error con impacto en este periodo.</TableCell></TableRow>
                )}
                {!!data?.familias?.length && (
                  <TableRow sx={{ '& td': { fontWeight: 800, bgcolor: '#FAF7F2', borderTop: '2px solid #E0D9CE' } }}>
                    <TableCell>Totales</TableCell>
                    <TableCell align="right">{data.familias.reduce((s, f) => s + n(f.tareas), 0)}</TableCell>
                    <TableCell align="right">{data.familias.reduce((s, f) => s + n(f.reaperturas), 0)}</TableCell>
                    <TableCell align="right">{data.familias.reduce((s, f) => s + n(f.guias), 0)}</TableCell>
                    <TableCell align="right">{fmtMXN(n(tot.no_cobrado))}</TableCell>
                    <TableCell align="right">{fmtMXN(n(tot.cobrado_de_mas))}</TableCell>
                    <TableCell align="right">{fmtMXN(n(tot.en_riesgo))}</TableCell>
                    <TableCell align="right" sx={{ color: '#1E7D34' }}>{fmtMXN(n(tot.recuperado))}</TableCell>
                    <TableCell align="right">{fmtMXN(n(tot.condonado))}</TableCell>
                    <TableCell align="right" sx={{ color: n(tot.pendiente_decision) > 0 ? '#C0392B' : 'inherit' }}>{fmtMXN(n(tot.pendiente_decision))}</TableCell>
                    <TableCell align="right">{fmtMXN(n(tot.monto_total))}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </Paper>

      <Snackbar open={!!snack} autoHideDuration={4000} onClose={() => setSnack(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {snack ? <Alert severity={snack.sev} onClose={() => setSnack(null)}>{snack.msg}</Alert> : undefined}
      </Snackbar>
    </Box>
  );
}
