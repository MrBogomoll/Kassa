package com.mrbogomoll.kassaledger;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.util.ArrayList;

/** Provides one read-only, URI-granted APK to the system installer. */
public final class UpdateFileProvider extends ContentProvider {
    static final String APK_TYPE = "application/vnd.android.package-archive";
    static File directory(Context context) { return new File(context.getCacheDir(), "stable-updates"); }

    static Uri uri(Context context, File apk) {
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".updates")
                .appendPath(apk.getName()).build();
    }

    @Override public boolean onCreate() { return true; }

    private File path(Uri uri) {
        String name = uri.getLastPathSegment();
        if (uri.getPathSegments().size() != 1 || name == null || !name.matches("[a-f0-9]{64}\\.apk")
                || !uri.getAuthority().equals(getContext().getPackageName() + ".updates"))
            throw new IllegalArgumentException("Недопустимый адрес APK.");
        return new File(directory(getContext()), name);
    }

    @Override public String getType(Uri uri) { path(uri); return APK_TYPE; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("Только чтение.");
        return ParcelFileDescriptor.open(path(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        File apk = path(uri);
        String[] columns = projection != null ? projection : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        ArrayList<String> names = new ArrayList<>();
        ArrayList<Object> row = new ArrayList<>();
        for (String column : columns) {
            if (OpenableColumns.DISPLAY_NAME.equals(column)) { names.add(column); row.add("Kassa-Android.apk"); }
            if (OpenableColumns.SIZE.equals(column)) { names.add(column); row.add(apk.length()); }
        }
        MatrixCursor cursor = new MatrixCursor(names.toArray(new String[0]), 1);
        if (apk.isFile()) cursor.addRow(row);
        return cursor;
    }

    @Override public Uri insert(Uri u, ContentValues v) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri u, String s, String[] a) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri u, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
}
