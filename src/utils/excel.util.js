const path = require('path');
const XLSX = require('xlsx');
const AppError = require('./error.util');

const normalizeHeader = (header) =>
  String(header).trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');

/**
 * Normalizes missing or 'LOCATION NOT DEFINED' values to 'NN' (No Location).
 */
const normalizeLocation = (loc) => {
  const trimmed = String(loc || '').trim().toUpperCase();
  if (!trimmed || trimmed === 'LOCATION NOT DEFINED' || trimmed === 'NOT DEFINED') {
    return 'NN';
  }
  return trimmed;
};

/**
 * Sanitizes a user-supplied filename for safe display metadata (never used as a FS path).
 */
const sanitizeDisplayFilename = (name) => {
  const base = path.basename(String(name || 'inventory.xlsx'));
  const printable = Array.from(base)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('');
  return printable.replace(/[<>:"/\\|?*]/g, '_').slice(0, 180) || 'inventory.xlsx';
};

/**
 * Parses and validates an inventory spreadsheet (.xlsx, .xls, .csv).
 * Returns structured validation stats + deduplicated normalized rows.
 */
const parseInventoryExcelWithReport = (filePath) => {
  let workbook;
  try {
    workbook = XLSX.readFile(filePath);
  } catch {
    throw new AppError('Cannot read uploaded file. Make sure it is a valid .xlsx, .xls, or .csv file.', 422, 'INVENTORY_IMPORT_FAILED');
  }

  const sheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '' });

  if (!rawRows || rawRows.length === 0) {
    throw new AppError('The uploaded file is empty or has no data rows.', 422, 'INVENTORY_IMPORT_FAILED');
  }

  const firstRow = rawRows[0].map((c) => String(c).trim());
  const headerText = firstRow.join(' ').toLowerCase();
  const isHeader =
    headerText.includes('part') ||
    headerText.includes('barcode') ||
    headerText.includes('loc') ||
    headerText.includes('description') ||
    headerText.includes('mrp') ||
    headerText.includes('price') ||
    headerText.includes('stock') ||
    headerText.includes('qty');

  let colMap = {};
  let dataRows;
  let rowOffset;

  if (isHeader) {
    const requiredCols = ['part_no', 'barcode', 'location'];
    const aliases = {
      part_no: ['part_no', 'partno', 'part_number', 'partnumber', 'part_no.', 'item_no', 'itemno'],
      barcode: ['barcode', 'bar_code', 'barcode_no', 'ean', 'upc'],
      location: ['location', 'loc', 'loc.', 'rack', 'rack_location', 'shelf'],
      description: ['description', 'desc', 'product_name', 'name', 'item_name', 'part_name'],
      price: ['price', 'selling_price', 'mrp', 'rate', 'unit_price', 'sellingprice'],
      stock: ['stock', 'qty', 'quantity', 'in_stock', 'instock', 'available_stock', 'balance'],
    };

    Object.keys(aliases).forEach((field) => {
      const idx = firstRow.findIndex((col) => {
        const normKey = normalizeHeader(col);
        return aliases[field].some((alias) => normalizeHeader(alias) === normKey);
      });
      if (idx !== -1) colMap[field] = idx;
    });

    requiredCols.forEach((col) => {
      if (colMap[col] === undefined) {
        throw new AppError(
          `Missing required column: "${col}". File must have columns: part_no, barcode, location.`,
          422,
          'INVENTORY_IMPORT_FAILED'
        );
      }
    });

    dataRows = rawRows.slice(1);
    rowOffset = 2;
  } else {
    colMap = { part_no: 0, barcode: 1, location: 2 };
    if (firstRow.length > 3) colMap.description = 3;
    if (firstRow.length > 4) colMap.price = 4;
    if (firstRow.length > 5) colMap.stock = 5;
    dataRows = rawRows;
    rowOffset = 1;
  }

  const errors = [];
  const groupedByBarcode = {};
  let totalNonEmptyRows = 0;

  dataRows.forEach((row, index) => {
    const rowNum = index + rowOffset;
    const getVal = (idx) => (idx !== undefined && idx < row.length ? String(row[idx]).trim() : '');

    const partNo = getVal(colMap.part_no).toUpperCase();
    const barcode = getVal(colMap.barcode);
    const location = normalizeLocation(getVal(colMap.location));
    const description = getVal(colMap.description);
    const priceStr = getVal(colMap.price);
    const stockStr = getVal(colMap.stock);

    if (!partNo && !barcode) {
      return;
    }

    totalNonEmptyRows += 1;

    if (partNo.includes('#') || barcode.includes('#') || location.includes('#')) {
      errors.push(`Row ${rowNum}: contains spreadsheet error value (#)`);
      return;
    }
    if (!partNo) {
      errors.push(`Row ${rowNum}: part_no is empty`);
      return;
    }
    if (!barcode) {
      errors.push(`Row ${rowNum}: barcode is empty`);
      return;
    }

    const price = parseFloat(priceStr.replace(/[^0-9.]/g, '')) || 0.0;
    const stock = parseInt(stockStr.replace(/[^0-9]/g, ''), 10) || 0;

    if (!groupedByBarcode[barcode]) {
      groupedByBarcode[barcode] = [];
    }
    groupedByBarcode[barcode].push({
      rowNum,
      part_no: partNo,
      barcode,
      location,
      description,
      price,
      stock,
    });
  });

  if (totalNonEmptyRows === 0) {
    throw new AppError('The uploaded file contains no valid data rows.', 422, 'INVENTORY_IMPORT_FAILED');
  }

  const products = [];
  const seenPartNos = new Set();
  const seenBarcodeLocations = new Set();
  let duplicateRows = 0;

  Object.keys(groupedByBarcode).forEach((barcodeKey) => {
    const group = groupedByBarcode[barcodeKey];
    const hasDefinedLocation = group.some((item) => item.location !== 'NN');
    const filteredGroup = hasDefinedLocation
      ? group.filter((item) => item.location !== 'NN')
      : group;

    duplicateRows += group.length - filteredGroup.length;

    filteredGroup.forEach((item) => {
      const partKey = item.part_no.toUpperCase();
      const barLocKey = `${item.barcode.toUpperCase()}@${item.location.toUpperCase()}`;

      if (!seenPartNos.has(partKey) && !seenBarcodeLocations.has(barLocKey)) {
        seenPartNos.add(partKey);
        seenBarcodeLocations.add(barLocKey);
        products.push({
          part_no: item.part_no,
          barcode: item.barcode,
          location: item.location,
          description: item.description,
          price: item.price,
          stock: item.stock,
        });
      } else {
        duplicateRows += 1;
      }
    });
  });

  return {
    products,
    total_rows: totalNonEmptyRows,
    valid_rows: products.length,
    invalid_rows: errors.length,
    duplicate_rows: duplicateRows,
    errors,
  };
};

const parseInventoryExcel = (filePath) => {
  const report = parseInventoryExcelWithReport(filePath);
  if (report.errors.length > 0) {
    const err = new AppError('Upload validation failed.', 422, 'INVENTORY_IMPORT_FAILED');
    err.validationErrors = report.errors;
    throw err;
  }
  return report.products;
};

module.exports = {
  parseInventoryExcel,
  parseInventoryExcelWithReport,
  normalizeLocation,
  sanitizeDisplayFilename,
};
