// Excepciones de cobro (tarea 1242): pantalla para Gerencia / Dirección /
// Contabilidad. Lista las órdenes cuyo total no incluye el flete nacional que la
// regla manda cobrar, con su monto faltante, y permite marcarlas revisadas o
// descartadas. El detector vive en el backend (cobroExcepciones.ts); aquí solo
// se consulta y resuelve, no se mueve dinero.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Box, Paper, Typography, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, Chip, Button, ToggleButton, ToggleButtonGroup, CircularProgress,
  Tooltip, Snackbar, Alert, Stack, Collapse, IconButton,
} from '@mui/material';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import RefreshIcon from '@mui/icons-material/Refresh';
import api from '../services/api';
import { fmtMXN } from '../utils/packageCosts';

interface Excepcion {
  id: number;
  tipo: string;
  order_reference: string | null;
  service_type: string | null;
  client_id: number | null;
  charged: number | string | null;
  should_be: number | string | null;
  shortfall: number | string | null;
  guias: number | null;
  carriers: string | null;
  detalle: any;
  order_created_at: string | null;
  order_status: string | null;
  detectada_at: string;
  estado: string;
  resuelta_at: string | null;
  nota_resolucion: string | null;
}

const ESTADOS = [
  { key: 'abierta', label: 'Abiertas' },
  { key: 'revisada', label: 'Revisadas' },
  { key: 'descartada', label: 'Descartadas' },
  { key: 'corregida', label: 'Corregidas' },
  { key: 'todas', label: 'Todas' },
];

const num = (v: any) => Number(v) || 0;
const fecha = (s: string | null) => (s ? new Date(s).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

function estadoChip(estado: string) {
  const map: Record<string, { color: any; label: string }> = {
    abierta: { color: 'warning', label: 'Abierta' },
    revisada: { color: 'info', label: 'Revisada' },
    descartada: { color: 'default', label: 'Descartada' },
    corregida: { color: 'success', label: 'Corregida' },
  };
  const c = map[estado] || { color: 'default', label: estado };
  return <Chip size="small" color={c.color} label={c.label} />;
}

function Fila({ ex, onResolver }: { ex: Excepcion; onResolver: (id: number, estado: string) => void }) {
  const [open, setOpen] = useState(false);
  const motivos: any[] = ex.detalle?.motivos || [];
  const yaPagada = ['paid', 'completed'].includes(String(ex.order_status || ''));
  return (
    <>
      <TableRow hover>
        <TableCell>
          <IconButton size="small" onClick={() => setOpen((o) => !o)} aria-label="detalle">
            {open ? <KeyboardArrowUpIcon fontSize="small" /> : <KeyboardArrowDownIcon fontSize="small" />}
          </IconButton>
        </TableCell>
        <TableCell sx={{ fontFamily: 'monospace' }}>{ex.order_reference || '—'}</TableCell>
        <TableCell>{ex.service_type || '—'}</TableCell>
        <TableCell>{ex.carriers || '—'}</TableCell>
        <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{fmtMXN(num(ex.charged))}</TableCell>
        <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{fmtMXN(num(ex.should_be))}</TableCell>
        <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: 'error.main' }}>
          {fmtMXN(num(ex.shortfall))}
        </TableCell>
        <TableCell>
          <Stack direction="row" spacing={0.5} alignItems="center">
            {yaPagada
              ? <Tooltip title="Ya pagada: decisión de recuperación"><Chip size="small" variant="outlined" label="pagada" /></Tooltip>
              : <Chip size="small" variant="outlined" color="warning" label="por cobrar" />}
          </Stack>
        </TableCell>
        <TableCell>{fecha(ex.order_created_at)}</TableCell>
        <TableCell>{estadoChip(ex.estado)}</TableCell>
        <TableCell align="right">
          {ex.estado === 'abierta' && (
            <Stack direction="row" spacing={0.5} justifyContent="flex-end">
              <Button size="small" variant="outlined" onClick={() => onResolver(ex.id, 'revisada')}>Revisada</Button>
              <Button size="small" variant="text" color="inherit" onClick={() => onResolver(ex.id, 'descartada')}>Descartar</Button>
            </Stack>
          )}
        </TableCell>
      </TableRow>
      <TableRow>
        <TableCell sx={{ py: 0 }} colSpan={11}>
          <Collapse in={open} timeout="auto" unmountOnExit>
            <Box sx={{ m: 1, p: 1.5, bgcolor: 'action.hover', borderRadius: 1 }}>
              <Typography variant="subtitle2" gutterBottom>Flete que falta, por guía</Typography>
              {motivos.length === 0 ? (
                <Typography variant="body2" color="text.secondary">Sin desglose.</Typography>
              ) : (
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Guía</TableCell>
                      <TableCell>Paquetería</TableCell>
                      <TableCell align="right">Cajas</TableCell>
                      <TableCell align="right">Esperado</TableCell>
                      <TableCell align="right">Sellado</TableCell>
                      <TableCell align="right">Falta</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {motivos.map((m, i) => (
                      <TableRow key={i}>
                        <TableCell sx={{ fontFamily: 'monospace' }}>{m.guia}</TableCell>
                        <TableCell>{m.carrier}</TableCell>
                        <TableCell align="right">{m.cajas}</TableCell>
                        <TableCell align="right">{fmtMXN(num(m.esperado))}</TableCell>
                        <TableCell align="right">{fmtMXN(num(m.sellado))}</TableCell>
                        <TableCell align="right" sx={{ fontWeight: 700 }}>{fmtMXN(num(m.falta))}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              {ex.nota_resolucion && (
                <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
                  Nota: {ex.nota_resolucion}
                </Typography>
              )}
            </Box>
          </Collapse>
        </TableCell>
      </TableRow>
    </>
  );
}

export default function CobroExcepcionesPage() {
  const [estado, setEstado] = useState('abierta');
  const [rows, setRows] = useState<Excepcion[]>([]);
  const [resumen, setResumen] = useState<{ n: number; monto: number }>({ n: 0, monto: 0 });
  const [loading, setLoading] = useState(false);
  const [snack, setSnack] = useState<{ msg: string; sev: 'success' | 'error' } | null>(null);

  const cargar = useCallback(async (est: string) => {
    setLoading(true);
    try {
      const res = await api.get('/admin/cobro-excepciones', { params: { estado: est } });
      setRows(res.data?.excepciones || []);
      const r = res.data?.resumen || {};
      setResumen({ n: Number(r.n) || 0, monto: Number(r.monto) || 0 });
    } catch (e: any) {
      setSnack({ msg: e?.response?.data?.error || 'Error al cargar excepciones', sev: 'error' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { cargar(estado); }, [estado, cargar]);

  const resolver = async (id: number, nuevoEstado: string) => {
    try {
      await api.patch(`/admin/cobro-excepciones/${id}`, { estado: nuevoEstado });
      setSnack({ msg: nuevoEstado === 'descartada' ? 'Excepción descartada' : 'Marcada como revisada', sev: 'success' });
      cargar(estado);
    } catch (e: any) {
      setSnack({ msg: e?.response?.data?.error || 'No se pudo actualizar', sev: 'error' });
    }
  };

  const totalFaltante = useMemo(
    () => rows.reduce((s, r) => s + num(r.shortfall), 0),
    [rows],
  );

  return (
    <Box sx={{ p: { xs: 1.5, md: 2 } }}>
      <Typography variant="h5" fontWeight={700} gutterBottom>Excepciones de cobro</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Órdenes cuyo total no incluye el flete nacional que la regla manda cobrar. No se bloquea
        ningún cobro: aquí se revisa y se corrige antes de cobrar, o se concilia después.
      </Typography>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mb: 2 }}>
        <Paper variant="outlined" sx={{ p: 1.5, flex: 1 }}>
          <Typography variant="overline" color="text.secondary">Excepciones abiertas</Typography>
          <Typography variant="h6" fontWeight={700}>{resumen.n}</Typography>
        </Paper>
        <Paper variant="outlined" sx={{ p: 1.5, flex: 1 }}>
          <Typography variant="overline" color="text.secondary">Flete sin cobrar (abiertas)</Typography>
          <Typography variant="h6" fontWeight={700} color="error.main">{fmtMXN(resumen.monto)}</Typography>
        </Paper>
      </Stack>

      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5, flexWrap: 'wrap', gap: 1 }}>
        <ToggleButtonGroup
          size="small" exclusive value={estado}
          onChange={(_e, v) => { if (v) setEstado(v); }}
        >
          {ESTADOS.map((e) => (
            <ToggleButton key={e.key} value={e.key}>{e.label}</ToggleButton>
          ))}
        </ToggleButtonGroup>
        <Box sx={{ flex: 1 }} />
        <Button startIcon={<RefreshIcon />} size="small" onClick={() => cargar(estado)}>Actualizar</Button>
      </Stack>

      <TableContainer component={Paper} variant="outlined">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell />
              <TableCell>Orden</TableCell>
              <TableCell>Servicio</TableCell>
              <TableCell>Paquetería</TableCell>
              <TableCell align="right">Cobrado</TableCell>
              <TableCell align="right">Debería ser</TableCell>
              <TableCell align="right">Falta</TableCell>
              <TableCell>Cobro</TableCell>
              <TableCell>Orden del</TableCell>
              <TableCell>Estado</TableCell>
              <TableCell align="right">Acciones</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={11} align="center" sx={{ py: 4 }}><CircularProgress size={28} /></TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={11} align="center" sx={{ py: 4 }}>
                <Typography color="text.secondary">Sin excepciones en este estado.</Typography>
              </TableCell></TableRow>
            ) : (
              rows.map((ex) => <Fila key={ex.id} ex={ex} onResolver={resolver} />)
            )}
          </TableBody>
        </Table>
      </TableContainer>

      {!loading && rows.length > 0 && estado !== 'abierta' && (
        <Typography variant="caption" color="text.secondary" sx={{ mt: 1, display: 'block' }}>
          Suma del faltante en esta vista: <strong>{fmtMXN(totalFaltante)}</strong>
        </Typography>
      )}

      <Snackbar open={!!snack} autoHideDuration={3500} onClose={() => setSnack(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        {snack ? <Alert severity={snack.sev} onClose={() => setSnack(null)}>{snack.msg}</Alert> : undefined}
      </Snackbar>
    </Box>
  );
}
